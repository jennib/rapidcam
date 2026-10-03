/**
 * Direct Machine Control (Web Serial / USB) Modal Dialog.
 *
 * Provides a clean interface for USB CNC connection, real-time DRO,
 * homing, jogging, origin zeroing, touch plate Z-probing, and G-code streaming
 * with manual tool change & ATC handling.
 */

import { registerModal } from "./modal";
import {
  CommandCancelledError,
  serialEngine,
  type MachineStatus,
  type StreamProgress,
  type ToolChangeInfo,
  isWebSerialSupported,
} from "../io/webserial";
import {
  getSerialBaudRate,
  setSerialBaudRate,
  getSerialProbeThickness,
  setSerialProbeThickness,
  getSerialProbeFeed,
  getHasToolChanger,
} from "../core/prefs";
import { formatLength } from "../core/units";
import { toast } from "./toast";
import { showError } from "./errorNotice";
import { desktopAppLink, webSerialUnsupportedMessage } from "../io/desktopDownload";
import type { CADDocument } from "../model/document";
import { t } from "../i18n";

export interface SerialControlOptions {
  doc?: CADDocument;
  gcode?: string;
  filename?: string;
  onClose?: () => void;
}

/**
 * Report a command nobody is awaiting (a jog, a jog cancel, pause/resume). A
 * command the operator's own STOP or disconnect cancelled says nothing — they
 * know. Without this a jog that times out is an unhandled rejection: invisible
 * to the operator, noise in the console.
 */
function reportCommandError(e: unknown): void {
  if (e instanceof CommandCancelledError) return;
  toast(e instanceof Error ? e.message : String(e));
}

/** Machine states in which starting a job is a mistake: it is moving, held, or waiting on someone. */
const MACHINE_BUSY: ReadonlySet<string> = new Set(["Run", "Jog", "Hold", "Door", "Home", "Tool"]);

const BAUD_RATES = [115200, 250000, 57600, 38400, 19200, 9600];
const JOG_STEPS_MM = [0.1, 1, 10, 50, 100];
const JOG_STEPS_IN = [0.001, 0.01, 0.1, 1];

export function showSerialControlDialog(opts: SerialControlOptions = {}): void {
  const displayUnit = opts.doc?.displayUnit ?? "mm";
  const isInch = displayUnit === "in";
  const jogSteps = isInch ? JOG_STEPS_IN : JOG_STEPS_MM;
  let currentJogStep = jogSteps[1]; // default 1mm or 0.01in
  const jogFeed = 1000; // mm/min

  const backdrop = document.createElement("div");
  backdrop.className = "tp-backdrop";

  const dialog = document.createElement("div");
  dialog.className = "tp-dialog";
  dialog.style.width = "540px";
  dialog.style.maxWidth = "calc(100vw - 32px)";
  dialog.style.maxHeight = "90vh";
  dialog.style.display = "flex";
  dialog.style.flexDirection = "column";
  dialog.addEventListener("click", (e) => e.stopPropagation());
  backdrop.appendChild(dialog);

  // Header
  const hdr = document.createElement("div");
  hdr.className = "tp-dialog-header";
  hdr.style.display = "flex";
  hdr.style.justifyContent = "space-between";
  hdr.style.alignItems = "center";

  const title = document.createElement("h3");
  title.textContent = t("serial.title");
  title.style.margin = "0";

  const hdrRight = document.createElement("div");
  hdrRight.style.cssText = "display:flex;align-items:center;gap:10px;";

  const hdrEstopBtn = document.createElement("button");
  hdrEstopBtn.style.cssText =
    "background:#d90429;color:#fff;border:1px solid #ef233c;border-radius:4px;font-size:12px;font-weight:800;padding:4px 10px;cursor:pointer;display:flex;align-items:center;gap:4px;box-shadow:0 2px 6px rgba(217,4,41,0.3);";
  hdrEstopBtn.textContent = t("serial.estop");
  hdrEstopBtn.title = t("serial.estopTip");
  hdrEstopBtn.addEventListener("click", async () => {
    await serialEngine.emergencyStop();
    toast(t("serial.estopped"));
  });

  const closeBtn = document.createElement("button");
  closeBtn.className = "tp-dialog-close";
  closeBtn.textContent = "✕";

  hdrRight.append(hdrEstopBtn, closeBtn);
  hdr.append(title, hdrRight);
  dialog.appendChild(hdr);

  // Body container
  const body = document.createElement("div");
  body.className = "tp-dialog-body";
  body.style.cssText = "display:flex;flex-direction:column;gap:14px;overflow-y:auto;padding:16px;";
  dialog.appendChild(body);

  let unregister: () => void = () => {};
  let cleanupEngineListeners: () => void = () => {};

  const close = () => {
    cleanupEngineListeners();
    unregister();
    backdrop.remove();
    opts.onClose?.();
  };
  closeBtn.addEventListener("click", close);

  // 1. Connection Bar
  const connCard = document.createElement("div");
  connCard.style.cssText =
    "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;background:var(--bg-card,#1d1e24);border:1px solid var(--border,#2c2e38);border-radius:6px;";

  const statusBadge = document.createElement("div");
  statusBadge.style.cssText =
    "display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;";
  const statusDot = document.createElement("span");
  statusDot.style.cssText = "width:8px;height:8px;border-radius:50%;background:#888;";
  const statusText = document.createElement("span");
  statusText.textContent = t("serial.statusDisconnected");
  statusBadge.append(statusDot, statusText);

  const connControls = document.createElement("div");
  connControls.style.cssText = "display:flex;align-items:center;gap:8px;";

  const baudSelect = document.createElement("select");
  baudSelect.className = "unit";
  baudSelect.style.padding = "4px 8px";
  for (const b of BAUD_RATES) {
    const o = document.createElement("option");
    o.value = String(b);
    o.textContent = t("serial.baud", { b });
    if (b === getSerialBaudRate()) o.selected = true;
    baudSelect.appendChild(o);
  }
  baudSelect.addEventListener("change", () => {
    setSerialBaudRate(Number(baudSelect.value));
  });

  const connectBtn = document.createElement("button");
  connectBtn.className = "cam-gen-btn";
  connectBtn.style.padding = "4px 14px";
  connectBtn.style.margin = "0";
  connectBtn.textContent = t("serial.btnConnect");

  connControls.append(baudSelect, connectBtn);
  connCard.append(statusBadge, connControls);
  body.appendChild(connCard);

  // Check browser support first, then the Firefox advisory. Support has to come first: a
  // Firefox WITHOUT `navigator.serial` can't connect at all, and showing it "experimental,
  // may have trouble" over an enabled Connect button that then throws is the wrong message.
  const isFirefox = typeof navigator !== "undefined" && /firefox/i.test(navigator.userAgent);
  const noticeStyle =
    "padding:10px;background:rgba(255,180,0,0.1);border:1px solid rgba(255,180,0,0.3);border-radius:6px;font-size:12px;color:#ffc107;";
  if (!isWebSerialSupported()) {
    const notice = document.createElement("div");
    notice.dataset.notice = "browser-support";
    notice.style.cssText = noticeStyle;
    notice.append(webSerialUnsupportedMessage());
    body.appendChild(notice);
    connectBtn.disabled = true;
  } else if (isFirefox) {
    const notice = document.createElement("div");
    notice.dataset.notice = "browser-support";
    notice.style.cssText = noticeStyle;
    notice.append(t("serial.firefoxNotice"), desktopAppLink(), t("serial.firefoxNoticeEnd"));
    body.appendChild(notice);
  }

  // 2. Machine State & Live DRO Card
  const droCard = document.createElement("div");
  droCard.style.cssText =
    "display:flex;flex-direction:column;gap:10px;padding:12px;background:var(--bg-card,#1d1e24);border:1px solid var(--border,#2c2e38);border-radius:6px;";

  const droHdr = document.createElement("div");
  droHdr.style.cssText = "display:flex;justify-content:space-between;align-items:center;";

  const statePill = document.createElement("span");
  statePill.style.cssText =
    "padding:2px 8px;border-radius:12px;font-size:11px;font-weight:bold;text-transform:uppercase;background:#333;color:#bbb;";
  statePill.textContent = "DISCONNECTED";

  const machineBtns = document.createElement("div");
  machineBtns.style.cssText = "display:flex;gap:6px;";

  const unlockBtn = document.createElement("button");
  unlockBtn.className = "btn";
  unlockBtn.style.padding = "2px 8px";
  unlockBtn.style.fontSize = "11px";
  unlockBtn.textContent = t("serial.btnUnlock");
  unlockBtn.title = t("serial.unlockTip");
  unlockBtn.addEventListener("click", async () => {
    try {
      await serialEngine.unlock();
      toast(t("serial.sentUnlock"));
    } catch (e: any) {
      toast(e.message);
    }
  });

  const homeBtn = document.createElement("button");
  homeBtn.className = "btn";
  homeBtn.style.padding = "2px 8px";
  homeBtn.style.fontSize = "11px";
  homeBtn.textContent = t("serial.btnHome");
  homeBtn.title = t("serial.homeTip");
  homeBtn.addEventListener("click", async () => {
    try {
      toast(t("serial.homingMachine"));
      await serialEngine.home();
      toast(t("serial.homingComplete"));
    } catch (e: any) {
      toast(e.message);
    }
  });

  machineBtns.append(unlockBtn, homeBtn);
  droHdr.append(statePill, machineBtns);
  droCard.appendChild(droHdr);

  // DRO Numerical Readout Grid
  const droGrid = document.createElement("div");
  droGrid.style.cssText = "display:grid;grid-template-columns:repeat(3, 1fr);gap:8px;";

  const createAxisBlock = (axis: "X" | "Y" | "Z") => {
    const col = document.createElement("div");
    col.style.cssText =
      "display:flex;flex-direction:column;align-items:center;padding:8px;background:rgba(0,0,0,0.25);border-radius:4px;";

    const label = document.createElement("div");
    label.style.cssText = "font-size:11px;font-weight:bold;color:#888;";
    label.textContent = `${axis} (${displayUnit})`;

    const val = document.createElement("div");
    val.id = `dro-val-${axis.toLowerCase()}`;
    val.style.cssText =
      "font-size:18px;font-weight:bold;font-family:monospace;color:#5aa0ff;margin:4px 0;";
    val.textContent = "0.000";

    const zeroBtn = document.createElement("button");
    zeroBtn.className = "btn";
    zeroBtn.style.cssText = "font-size:10px;padding:2px 6px;width:100%;margin-top:2px;";
    zeroBtn.textContent = t("serial.btnZeroAxis", { axis });
    zeroBtn.addEventListener("click", async () => {
      try {
        await serialEngine.zeroAxis(axis);
        toast(t("serial.setAxisZero", { axis }));
      } catch (e: any) {
        toast(e.message);
      }
    });

    col.append(label, val, zeroBtn);
    return { col, val };
  };

  const xBlock = createAxisBlock("X");
  const yBlock = createAxisBlock("Y");
  const zBlock = createAxisBlock("Z");
  droGrid.append(xBlock.col, yBlock.col, zBlock.col);
  droCard.appendChild(droGrid);

  // DRO Origin Utilities
  const droOriginRow = document.createElement("div");
  droOriginRow.style.cssText = "display:flex;justify-content:space-between;gap:8px;margin-top:4px;";

  const zeroAllBtn = document.createElement("button");
  zeroAllBtn.className = "btn";
  zeroAllBtn.style.cssText = "flex:1;font-size:11px;padding:4px 8px;";
  zeroAllBtn.textContent = t("serial.btnZeroAll");
  zeroAllBtn.addEventListener("click", async () => {
    try {
      await serialEngine.zeroAll();
      toast(t("serial.workOriginSet"));
    } catch (e: any) {
      toast(e.message);
    }
  });

  const goOriginBtn = document.createElement("button");
  goOriginBtn.className = "btn";
  goOriginBtn.style.cssText = "flex:1;font-size:11px;padding:4px 8px;";
  goOriginBtn.textContent = t("serial.btnGoOrigin");
  goOriginBtn.addEventListener("click", async () => {
    try {
      await serialEngine.goToWorkOrigin();
      toast(t("serial.movedToXY"));
    } catch (e: any) {
      toast(e.message);
    }
  });

  droOriginRow.append(zeroAllBtn, goOriginBtn);
  droCard.appendChild(droOriginRow);
  body.appendChild(droCard);

  // 3. Jog Controls & Z-Probe
  const jogCard = document.createElement("div");
  jogCard.style.cssText =
    "display:flex;flex-direction:column;gap:10px;padding:12px;background:var(--bg-card,#1d1e24);border:1px solid var(--border,#2c2e38);border-radius:6px;";

  const jogHdr = document.createElement("div");
  jogHdr.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
  const jogTitle = document.createElement("div");
  jogTitle.style.cssText = "font-size:12px;font-weight:bold;color:#bbb;";
  jogTitle.textContent = t("serial.jogTitle");

  // Step selector
  const stepRow = document.createElement("div");
  stepRow.style.cssText = "display:flex;gap:4px;";
  const stepBtns: HTMLButtonElement[] = [];

  for (const s of jogSteps) {
    const btn = document.createElement("button");
    btn.className = "btn";
    btn.style.cssText = "padding:2px 6px;font-size:11px;";
    btn.textContent = `${s}${displayUnit}`;
    if (s === currentJogStep) {
      btn.classList.add("btn-primary");
    }
    btn.addEventListener("click", () => {
      currentJogStep = s;
      for (const b of stepBtns) b.classList.remove("btn-primary");
      btn.classList.add("btn-primary");
    });
    stepBtns.push(btn);
    stepRow.appendChild(btn);
  }

  jogHdr.append(jogTitle, stepRow);
  jogCard.appendChild(jogHdr);

  // Jog Buttons Layout (XY pad on left, Z column on right)
  const jogPadRow = document.createElement("div");
  jogPadRow.style.cssText =
    "display:flex;justify-content:space-around;align-items:center;gap:16px;margin:4px 0;";

  // XY Grid
  const xyGrid = document.createElement("div");
  xyGrid.style.cssText = "display:grid;grid-template-columns:repeat(3, 46px);gap:5px;";

  const createJogBtn = (label: string, onClick: () => void, isStop = false) => {
    const b = document.createElement("button");
    b.className = "btn";
    if (isStop) {
      b.style.cssText =
        "height:38px;font-weight:800;font-size:11px;background:#d90429;color:#fff;border:1px solid #ef233c;border-radius:4px;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 2px 6px rgba(217,4,41,0.35);";
    } else {
      b.style.cssText =
        "height:38px;font-weight:bold;font-size:13px;display:flex;align-items:center;justify-content:center;";
    }
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  };

  const jogAction = (axis: "X" | "Y" | "Z", dir: 1 | -1) => {
    const distMm = isInch ? currentJogStep * 25.4 * dir : currentJogStep * dir;
    serialEngine.jog(axis, distMm, jogFeed).catch(reportCommandError);
  };

  const emptyCell = () => {
    const d = document.createElement("div");
    return d;
  };

  xyGrid.append(
    emptyCell(),
    createJogBtn("Y+", () => jogAction("Y", 1)),
    emptyCell(),
    createJogBtn("X-", () => jogAction("X", -1)),
    createJogBtn(
      t("serial.btnJogStop"),
      () => serialEngine.cancelJog().catch(reportCommandError),
      true,
    ),
    createJogBtn("X+", () => jogAction("X", 1)),
    emptyCell(),
    createJogBtn("Y-", () => jogAction("Y", -1)),
    emptyCell(),
  );

  // Z Column
  const zCol = document.createElement("div");
  zCol.style.cssText = "display:flex;flex-direction:column;gap:6px;width:72px;";
  const zUp = createJogBtn("Z+ ▲", () => jogAction("Z", 1));
  zUp.style.height = "52px";
  const zDown = createJogBtn("Z- ▼", () => jogAction("Z", -1));
  zDown.style.height = "52px";
  zCol.append(zUp, zDown);

  // Probe Z Section
  const probeSection = document.createElement("div");
  probeSection.style.cssText =
    "display:flex;flex-direction:column;gap:6px;flex:1;padding:8px;background:rgba(0,0,0,0.2);border-radius:4px;";

  const probeTitle = document.createElement("div");
  probeTitle.style.cssText = "font-size:11px;font-weight:bold;color:#888;";
  probeTitle.textContent = t("serial.probeTitle");

  const probeInputRow = document.createElement("div");
  probeInputRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:11px;";
  const probeThickLab = document.createElement("span");
  probeThickLab.textContent = t("serial.probeThickness", { unit: displayUnit });

  const probeThickInput = document.createElement("input");
  probeThickInput.type = "number";
  probeThickInput.step = isInch ? "0.01" : "0.1";
  probeThickInput.className = "unit";
  probeThickInput.style.width = "60px";
  probeThickInput.style.padding = "2px 4px";
  const initThickMm = getSerialProbeThickness();
  probeThickInput.value = isInch ? (initThickMm / 25.4).toFixed(3) : initThickMm.toFixed(1);

  probeThickInput.addEventListener("change", () => {
    const val = parseFloat(probeThickInput.value);
    if (!Number.isNaN(val) && val > 0) {
      setSerialProbeThickness(isInch ? val * 25.4 : val);
    }
  });

  probeInputRow.append(probeThickLab, probeThickInput);

  const probeBtn = document.createElement("button");
  probeBtn.className = "btn btn-primary";
  probeBtn.style.cssText = "font-size:11px;padding:4px 8px;margin-top:2px;";
  probeBtn.textContent = t("serial.btnProbeZ");
  probeBtn.addEventListener("click", async () => {
    const thickMm = isInch
      ? parseFloat(probeThickInput.value) * 25.4
      : parseFloat(probeThickInput.value);
    if (Number.isNaN(thickMm) || thickMm <= 0) {
      toast(t("serial.invalidPlate"));
      return;
    }

    probeBtn.disabled = true;
    probeBtn.textContent = t("serial.probingZ");
    toast(t("serial.probingZ"));

    const res = await serialEngine.probeZ(thickMm, 25, getSerialProbeFeed());
    probeBtn.disabled = false;
    probeBtn.textContent = t("serial.btnProbeZ");

    if (res.ok) {
      toast(t("serial.zZeroed", { thickness: `${formatLength(thickMm, displayUnit)}${displayUnit}` }));
    } else {
      toast(t("serial.probeError", { error: res.error ?? "" }));
    }
  });

  probeSection.append(probeTitle, probeInputRow, probeBtn);

  jogPadRow.append(xyGrid, zCol, probeSection);
  jogCard.appendChild(jogPadRow);
  body.appendChild(jogCard);

  // 4. Tool Change Overlay (Conditionally Displayed)
  const toolChangeCard = document.createElement("div");
  toolChangeCard.style.cssText =
    "display:none;flex-direction:column;gap:8px;padding:12px;background:rgba(255,170,0,0.15);border:1px solid rgba(255,170,0,0.5);border-radius:6px;";

  const tcHdr = document.createElement("div");
  tcHdr.style.cssText = "font-size:13px;font-weight:bold;color:#ffb703;";
  tcHdr.textContent = t("serial.tcTitle");

  const tcDesc = document.createElement("div");
  tcDesc.style.cssText = "font-size:12px;";
  tcDesc.textContent = t("serial.insertToolNotice");

  const tcResumeBtn = document.createElement("button");
  tcResumeBtn.className = "cam-gen-btn";
  tcResumeBtn.style.cssText = "padding:6px 16px;margin-top:4px;";
  tcResumeBtn.textContent = t("serial.tcResume");
  tcResumeBtn.addEventListener("click", () => {
    serialEngine.resumeToolChange();
    toolChangeCard.style.display = "none";
    toast(t("serial.resumingJob"));
  });

  toolChangeCard.append(tcHdr, tcDesc, tcResumeBtn);
  body.appendChild(toolChangeCard);

  // 5. G-Code Streaming Card
  const streamCard = document.createElement("div");
  streamCard.style.cssText =
    "display:flex;flex-direction:column;gap:10px;padding:12px;background:var(--bg-card,#1d1e24);border:1px solid var(--border,#2c2e38);border-radius:6px;";

  const streamHdr = document.createElement("div");
  streamHdr.style.cssText = "display:flex;justify-content:space-between;align-items:center;";
  const streamTitle = document.createElement("div");
  streamTitle.style.cssText = "font-size:12px;font-weight:bold;color:#bbb;";
  streamTitle.textContent = opts.filename
    ? t("serial.streamTitleWithFile", { name: opts.filename })
    : t("serial.streamTitle");

  const streamStatus = document.createElement("div");
  streamStatus.style.cssText = "font-size:11px;color:#888;";
  streamStatus.textContent = t("serial.ready");

  streamHdr.append(streamTitle, streamStatus);
  streamCard.appendChild(streamHdr);

  // Progress Bar
  const progTrack = document.createElement("div");
  progTrack.style.cssText =
    "width:100%;height:10px;background:rgba(0,0,0,0.4);border-radius:5px;overflow:hidden;border:1px solid var(--border,#2c2e38);";
  const progFill = document.createElement("div");
  progFill.style.cssText =
    "width:0%;height:100%;background:linear-gradient(90deg, #5aa0ff, #00d2ff);transition:width 0.2s;";
  progTrack.appendChild(progFill);
  streamCard.appendChild(progTrack);

  // Progress Meta (Lines, Elapsed, Remaining)
  const progMeta = document.createElement("div");
  progMeta.style.cssText = "display:flex;justify-content:space-between;font-size:11px;color:#888;";
  const progLines = document.createElement("span");
  progLines.textContent = t("serial.progLines", { line: "0", total: "0", pct: "0" });
  const progTime = document.createElement("span");
  progTime.textContent = t("serial.progElapsed", { time: "00:00" });
  progMeta.append(progLines, progTime);
  streamCard.appendChild(progMeta);

  // Stream Action Buttons (Tiered layout with large Emergency Stop)
  const streamActions = document.createElement("div");
  streamActions.style.cssText = "display:flex;flex-direction:column;gap:8px;margin-top:6px;";

  const runRow = document.createElement("div");
  runRow.style.cssText = "display:flex;gap:8px;";

  const startBtn = document.createElement("button");
  startBtn.className = "cam-gen-btn";
  startBtn.style.cssText =
    "flex:2;height:38px;padding:6px 14px;margin:0;font-size:13px;font-weight:bold;";
  startBtn.textContent = t("serial.btnStreamStart");
  if (!opts.gcode) startBtn.disabled = true;

  const pauseBtn = document.createElement("button");
  pauseBtn.className = "btn";
  pauseBtn.style.cssText = "flex:1;height:38px;padding:6px 12px;font-size:13px;font-weight:bold;";
  pauseBtn.textContent = t("serial.btnStreamPause");
  pauseBtn.disabled = true;

  runRow.append(startBtn, pauseBtn);

  // Large Emergency Stop button
  const abortBtn = document.createElement("button");
  abortBtn.style.cssText =
    "width:100%;height:48px;background:#d90429;color:#ffffff;border:2px solid #ef233c;border-radius:6px;font-size:15px;font-weight:800;letter-spacing:0.5px;text-transform:uppercase;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;box-shadow:0 4px 12px rgba(217,4,41,0.35);transition:background 0.15s,transform 0.1s;";
  abortBtn.textContent = t("serial.emergencyStopAbort");
  abortBtn.title = t("serial.abortTip");
  abortBtn.disabled = true;

  abortBtn.addEventListener("mouseenter", () => {
    if (!abortBtn.disabled) abortBtn.style.background = "#ef233c";
  });
  abortBtn.addEventListener("mouseleave", () => {
    if (!abortBtn.disabled) abortBtn.style.background = "#d90429";
  });

  streamActions.append(runRow, abortBtn);
  streamCard.appendChild(streamActions);
  body.appendChild(streamCard);

  // Streaming Event Handlers
  let isPausedState = false;

  // Start is off while a job is running AND while the machine says it is busy: moving, held,
  // waiting at a door or a tool change. Starting then would queue lines behind motion nobody
  // asked for, or into a hold — which is exactly where a job that stopped on an error leaves
  // the machine until the operator presses STOP. Disconnected stays enabled, so the click
  // can still say "connect first".
  let jobActive = false;
  const syncStartButton = (state: string) => {
    startBtn.disabled = jobActive || (serialEngine.isConnected() && MACHINE_BUSY.has(state));
  };

  startBtn.addEventListener("click", async () => {
    if (!opts.gcode) return;
    if (!serialEngine.isConnected()) {
      toast(t("serial.connectFirst"));
      return;
    }

    jobActive = true;
    startBtn.disabled = true;
    pauseBtn.disabled = false;
    abortBtn.disabled = false;
    isPausedState = false;
    pauseBtn.textContent = t("serial.btnStreamPause");

    try {
      const result = await serialEngine.streamProgram(opts.gcode, {
        hasToolChanger: getHasToolChanger(),
        onProgress: (p: StreamProgress) => {
          progFill.style.width = `${p.percent}%`;
          progLines.textContent = t("serial.progLines", {
            line: String(p.currentLine),
            total: String(p.totalLines),
            pct: String(p.percent),
          });
          const elMin = Math.floor(p.elapsedSeconds / 60);
          const elSec = Math.floor(p.elapsedSeconds % 60);
          progTime.textContent = t("serial.progElapsed", {
            time: `${String(elMin).padStart(2, "0")}:${String(elSec).padStart(2, "0")}`,
          });
          streamStatus.textContent = p.status.toUpperCase();

          if (p.status === "tool_change") {
            toolChangeCard.style.display = "flex";
            tcDesc.textContent = t("serial.insertToolResume", { tool: p.activeTool ?? "" });
          }
        },
        onToolChange: (info: ToolChangeInfo) => {
          toolChangeCard.style.display = "flex";
          const diaLabel = info.diameter
            ? ` (⌀${formatLength(info.diameter, displayUnit)}${displayUnit})`
            : "";
          tcDesc.textContent = t("serial.insertToolResume", { tool: `${info.toolNumber}${diaLabel}` });
        },
      });
      // streamProgram reports a controller rejection in its result, not by
      // throwing — this used to say "Job completed!" for a job that stopped
      // on line 1 having cut nothing.
      if (result.status === "completed") {
        toast(t("serial.jobCompleted"));
      } else if (result.status === "error") {
        const stopped = t("serial.jobStoppedAt", {
          line: result.currentLine + 1,
          total: result.totalLines,
          gcode: result.currentGcodeLine,
          error: result.error ?? t("serial.controllerError"),
        });
        // The engine feed-holds the machine when a job stops on an error, so it stops where it
        // is instead of finishing its queued moves. Say so, and say what to do — but only when
        // the hold really went out.
        const msg = result.held ? `${stopped} ${t("serial.jobHeld")}` : stopped;
        streamStatus.textContent = "ERROR";
        const el = document.createElement("div");
        el.style.color = "#ff5555";
        el.textContent = `! ${msg}`;
        logBox.appendChild(el);
        logBox.scrollTop = logBox.scrollHeight;
        showError(msg);
      } else if (result.status === "aborted") {
        toast(t("serial.jobStopped"));
      }
    } catch (e: any) {
      toast(t("serial.streamError", { error: e.message }));
    } finally {
      jobActive = false;
      syncStartButton(serialEngine.getStatus().state);
      pauseBtn.disabled = true;
      abortBtn.disabled = true;
    }
  });

  pauseBtn.addEventListener("click", async () => {
    try {
      if (!isPausedState) {
        await serialEngine.feedHold();
        isPausedState = true;
        pauseBtn.textContent = t("serial.btnStreamResume");
        toast(t("serial.feedHold"));
      } else {
        await serialEngine.cycleStart();
        isPausedState = false;
        pauseBtn.textContent = t("serial.btnStreamPause");
        toast(t("serial.resumed"));
      }
    } catch (e) {
      // The hold or resume byte never left (port gone): the button keeps saying what is true.
      reportCommandError(e);
    }
  });

  abortBtn.addEventListener("click", async () => {
    await serialEngine.emergencyStop();
    syncStartButton(serialEngine.getStatus().state);
    pauseBtn.disabled = true;
    abortBtn.disabled = !serialEngine.isConnected();
    toast(t("serial.stoppedAborted"));
  });

  // 6. Console / Terminal Accordion
  const logCard = document.createElement("details");
  logCard.style.cssText =
    "padding:8px 12px;background:var(--bg-card,#1d1e24);border:1px solid var(--border,#2c2e38);border-radius:6px;font-size:12px;";
  const logSummary = document.createElement("summary");
  logSummary.style.cssText = "cursor:pointer;font-weight:bold;color:#888;";
  logSummary.textContent = t("serial.consoleTitle");
  logCard.appendChild(logSummary);

  const logBox = document.createElement("div");
  logBox.style.cssText =
    "height:80px;overflow-y:auto;background:#101114;border:1px solid #222;border-radius:4px;padding:6px;font-family:monospace;font-size:11px;color:#00ff99;margin-top:6px;";
  logCard.appendChild(logBox);

  const cmdRow = document.createElement("div");
  cmdRow.style.cssText = "display:flex;gap:6px;margin-top:6px;";
  const cmdInput = document.createElement("input");
  cmdInput.type = "text";
  cmdInput.placeholder = t("serial.cmdPlaceholder");
  cmdInput.className = "unit";
  cmdInput.style.flex = "1";

  const cmdSend = document.createElement("button");
  cmdSend.className = "btn";
  cmdSend.textContent = t("serial.btnSend");

  // One console line. Built with textContent: the text is what the operator typed and what the
  // controller (or an error message quoting the command) answered, so a "<" in it is a
  // character to show, not markup to parse.
  const echo = (text: string, color?: string) => {
    const row = document.createElement("div");
    if (color) row.style.color = color;
    row.textContent = text;
    logBox.appendChild(row);
    if (logBox.children.length > 50) logBox.firstChild?.remove();
    logBox.scrollTop = logBox.scrollHeight;
  };

  const sendManualCmd = async () => {
    const val = cmdInput.value.trim();
    if (!val) return;
    cmdInput.value = "";
    try {
      const res = await serialEngine.sendCommand(val);
      echo(`> ${val} → ${res}`);
    } catch (e: any) {
      echo(`> ${val} → ${e.message}`, "#ff5555");
    }
  };

  cmdSend.addEventListener("click", sendManualCmd);
  cmdInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void sendManualCmd();
  });

  cmdRow.append(cmdInput, cmdSend);
  logCard.appendChild(cmdRow);
  body.appendChild(logCard);

  // Engine Event Listeners
  const updateUIStatus = (s: MachineStatus) => {
    const isConn = s.state !== "Disconnected";
    statusDot.style.background = isConn ? "#00ff99" : "#888";
    // "Unknown" = port open, controller silent (rebooting, or wrong baud rate).
    statusText.textContent = !isConn
      ? t("serial.statusDisconnected")
      : s.state === "Unknown"
        ? t("serial.statusWaiting")
        : t("serial.statusConnectedSimple");
    connectBtn.textContent = isConn ? t("serial.btnDisconnect") : t("serial.btnConnect");
    connectBtn.className = isConn ? "btn" : "cam-gen-btn";
    abortBtn.disabled = !isConn;
    abortBtn.style.opacity = isConn ? "1" : "0.5";
    abortBtn.style.cursor = isConn ? "pointer" : "not-allowed";
    hdrEstopBtn.disabled = !isConn;
    hdrEstopBtn.style.opacity = isConn ? "1" : "0.5";
    hdrEstopBtn.style.cursor = isConn ? "pointer" : "not-allowed";

    statePill.textContent = s.state.toUpperCase();
    if (s.state === "Idle") {
      statePill.style.background = "rgba(0,255,150,0.2)";
      statePill.style.color = "#00ff99";
    } else if (s.state === "Run" || s.state === "Jog") {
      statePill.style.background = "rgba(0,180,255,0.2)";
      statePill.style.color = "#00d2ff";
    } else if (s.state === "Hold" || s.state === "Tool") {
      statePill.style.background = "rgba(255,180,0,0.2)";
      statePill.style.color = "#ffb703";
    } else if (s.state === "Alarm") {
      statePill.style.background = "rgba(255,50,50,0.2)";
      statePill.style.color = "#ff5555";
    } else {
      statePill.style.background = "#333";
      statePill.style.color = "#bbb";
    }

    syncStartButton(s.state);

    const fmt = (v: number) => (isInch ? (v / 25.4).toFixed(3) : v.toFixed(3));
    xBlock.val.textContent = fmt(s.wpos.x);
    yBlock.val.textContent = fmt(s.wpos.y);
    zBlock.val.textContent = fmt(s.wpos.z);
  };

  const offStatus = serialEngine.onStatus(updateUIStatus);
  const offLog = serialEngine.onLog((line: string, dir: "in" | "out") => {
    const el = document.createElement("div");
    el.style.color = dir === "out" ? "#5aa0ff" : "#00ff99";
    el.textContent = `${dir === "out" ? ">" : "<"} ${line}`;
    logBox.appendChild(el);
    if (logBox.children.length > 50) logBox.firstChild?.remove();
    logBox.scrollTop = logBox.scrollHeight;
  });

  cleanupEngineListeners = () => {
    offStatus();
    offLog();
  };

  // Connect Button Action
  connectBtn.addEventListener("click", async () => {
    if (serialEngine.isConnected()) {
      await serialEngine.disconnect();
      toast(t("serial.disconnectedMsg"));
    } else {
      try {
        connectBtn.disabled = true;
        connectBtn.textContent = t("serial.statusConnecting");
        const ok = await serialEngine.connect(getSerialBaudRate());
        if (ok) {
          toast(t("serial.connectedUsb"));
        }
      } catch (err: any) {
        toast(t("serial.connectFailed", { error: err.message }));
      } finally {
        connectBtn.disabled = false;
        updateUIStatus(serialEngine.getStatus());
      }
    }
  });

  // Initial State Render
  updateUIStatus(serialEngine.getStatus());

  document.body.appendChild(backdrop);
  unregister = registerModal(backdrop, close);
}
