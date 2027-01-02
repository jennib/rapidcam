/**
 * Central registry of every localStorage key the app uses.
 *
 * One place to see all keys (so two features can't silently collide) and the
 * only place key strings are written as literals — importing a constant instead
 * of retyping a string removes the "a typo creates a brand-new key" bug class.
 * That claim is now enforced rather than asserted: `storageKeys.test.ts` scans
 * `src/`, `cli/`, `e2e/`, `mcp/` and `scripts/` for stray
 * `localStorage.getItem("...")` literals and fails naming the file and the key.
 *
 * It was false twice. First in `stitchDialog.ts`, which typed
 * `rapidcam:stitch:settings` inline and so appeared in no inventory. Then in
 * the guard itself, which at first scanned only `src/` while nine more keys sat
 * hardcoded in `cli/` and `e2e/` — where a rename's find-and-replace reaches
 * them but nothing checks them. That second gap is the quieter one: an e2e
 * `removeItem` aimed at a key that has since been renamed is a no-op, so the
 * spec goes on passing while testing nothing.
 *
 * A PRE-RENAME key name is the exception and is allowed to be a literal, because
 * it is data — see {@link LegacyStorageKeys}.
 *
 * ## Why the values may look "wrong" to change
 *
 * A key's string VALUE is the address of a real user's saved data. Changing one
 * without moving what lives there orphans it: their tool library, laser recipes
 * and machine profile simply stop resolving, silently, with no error to explain
 * it. For most of this file's life that made the values frozen, which is why
 * they had drifted into four prefixes (`rapidcam_`, `rapidcam-`, `rapidcam:`
 * and `rapidcam.`) that nobody could tidy. (This sentence once read `rcam_`,
 * `rcam-`… — the rename's find-and-replace rewrote the history it records.)
 *
 * The RapidCAM → rcam rename (2026-09-08) lifted that, once: {@link LegacyStorageKeys} in
 * `storageMigration.ts` moves every old address to its new one on first load,
 * so the values below could be renamed AND normalised onto a single `rcam:`
 * prefix in the same pass. That was a one-time licence, not a new freedom.
 *
 * The name went back to RapidCAM on 2026-09-24 and the keys deliberately did
 * NOT: `rcam:` is now simply the prefix, like the `.rcam` extension, and a
 * second migration would have cost users a round trip for nothing visible.
 *
 * **The rule is back in force.** To change a value now, add a pair to the
 * migration table in the same commit — `storageMigration.test.ts` fails if a
 * value here has no route from its predecessor.
 *
 * A brand-new key is the one case with nothing to migrate FROM, and inventing a
 * pre-rename name for it would put a false entry in the only written record of
 * what these keys used to be called. Those are named in `POST_RENAME_KEYS` in
 * that test instead — one deliberate line per key.
 */
export const StorageKeys = {
  /** Analytics choice: "denied" turns it off; absent (the default) or "granted" means on. */
  analyticsConsent: "rcam:analytics-consent",
  /**
   * Session-replay consent choice ("granted" | "denied"). Separate from, and
   * stricter than, `analyticsConsent`: replay records the actual on-screen
   * drawing (canvas pixels), so it requires its own explicit opt-in and
   * defaults off even when usage analytics is allowed.
   */
  analyticsReplayConsent: "rcam:analytics-replay-consent",
  /** Serialized user tool library. */
  toolLibrary: "rcam:tool-library",
  /** Ids of BUILT-IN tools the user deleted, as a JSON array. `loadLibrary` puts
   *  back any built-in that is missing, so a new built-in reaches an existing
   *  library; without this list it cannot tell "never seen" from "deleted on
   *  purpose", and a deleted built-in came straight back. */
  toolLibraryRemovedBuiltins: "rcam:tool-library-removed-builtins",
  /** Set once the one-time T-number backfill of built-in tools has run. Without
   *  it the backfill ran on EVERY load, so clearing a built-in's Tool # (blank =
   *  unassigned) was undone the moment the library was read again. */
  toolLibraryNumbersBackfilled: "rcam:tool-library-numbers-backfilled",
  /** Set once the inch built-ins' feeds have been rounded in inches
   *  (cam/toolLibrary.ts `INCH_ROUNDED`). Run once for the same reason as the
   *  backfill: after it, a 1000 mm/min on the 1/8" end mill is one someone typed. */
  toolLibraryInchFeedsRounded: "rcam:tool-library-inch-feeds-rounded",
  /** Set once the built-in end mills have been given their flute count
   *  (cam/toolLibrary.ts `backfillBuiltinFlutes`). Run once: after it, a
   *  built-in with no count is one the user cleared on purpose. */
  toolLibraryFlutesBackfilled: "rcam:tool-library-flutes-backfilled",
  /** Saved reusable blocks (name + member snapshots in local frame). */
  blockLibrary: "rcam:block-library",
  /** Saved laser material recipes (power/speed/passes per material + job kind).
   *  Personal to the machine — never referenced by id from a saved .rcam. */
  laserPresets: "rcam:laser-presets",
  /** Post-processor for a spindle head. Stored per head type because machine
   *  type is a property of the DESIGN — one flat post would meet a laser
   *  design with a mill controller. Moved off the document in .rcam v3. */
  postMill: "rcam:machine:post-mill",
  /** Post-processor for a beam head. See {@link postMill}. */
  postLaser: "rcam:machine:post-laser",
  /** Where the side panels sit and how wide the side columns are,
   *  as JSON (ui/panelDock.ts). Absent: all on the right, 250 px. */
  panelLayout: "rcam:panel-layout",
  /** Folded groups of the Properties panel, as JSON (ui/propertiesBar/groupFolds.ts). */
  propertiesFolds: "rcam:properties-folds",
  /** Pre-rename keys already carried across, as a JSON array (core/storageMigration.ts). */
  migratedKeys: "rcam:migrated-keys",
  /** Ruida laser controller: the corner it homes to. */
  ruidaHomingCorner: "rcam:machine:ruida-homing-corner",
  /** Ruida laser controller: the byte its files are scrambled with, as hex text. */
  ruidaMagicByte: "rcam:machine:ruida-magic-byte",
  /** Machine has an automatic tool changer (emit T/M6). Moved off the document
   *  in .rcam v3 — it is a router capability, not a property of a drawing. */
  hasToolChanger: "rcam:machine:has-tool-changer",
  pauseManualToolChange: "rcam:machine:pause-manual-tool-change",
  drawingCheck: "rcam:experimental:drawing-check",
  /** Which axis word this machine's 4th axis answers to ("A" | "B"). */
  rotaryAxisWord: "rcam:machine:rotary-axis-word",
  /** Chord tolerance (mm) for flattening arcs into a rotary wrap — a controller
   *  capability, so machine-wide rather than per design. */
  rotaryArcTolerance: "rcam:machine:rotary-arc-tolerance",
  /** Machine travel envelope "WxH" in mm, or absent when the user hasn't said.
   *  Absent is the DEFAULT and must stay usable: requiring a bed size before you
   *  can draw is the setup friction this app exists to avoid. */
  machineBed: "rcam:machine:bed",
  /** Which listed machine (cam/machinePresets.ts id) filled in the bed, or absent.
   *  Only remembers the pick for the dialog; the bed itself is `machineBed`. */
  machinePreset: "rcam:machine:preset",
  /** How the (mill) machine moves, as JSON `{ rapidXY?, rapidZ?, accel? }` — rapid
   *  speeds in mm/min and acceleration in mm/s². Absent is the DEFAULT and must
   *  stay usable: it simply means the run-time estimate stays a constant-feed
   *  ballpark. Never guessed on the user's behalf. */
  machineMotion: "rcam:machine:motion",
  /** The highest retract (mm above the stock top) the owner allows the generator to
   *  raise a toolpath to so its rapids clear a clamp. Absent is the DEFAULT and means
   *  the lift is OFF — a rapid across a clamp is then only reported, never changed.
   *  A ceiling, never a target: we do not know their Z travel or tool length. */
  machineClampCeiling: "rcam:machine:clamp-ceiling",
  /** Where zero is on a NEW drawing, as "left-front-top". A drawing that exists keeps its own. */
  machineDefaultOrigin: "rcam:machine:default-origin",
  /** The tufting machine, as JSON (cam/tufting/tuftMachine.ts `TuftMachine`):
   *  needle Z positions, how the gun turns, how it is switched. Absent = the
   *  defaults. Read through `sanitizeTuftMachine`, never raw. */
  machineTufting: "rcam:machine:tufting",
  /** Custom G-code program-start snippet. */
  gcodeCustomStart: "rcam:gcode:custom-start",
  /** Custom G-code program-end snippet. */
  gcodeCustomEnd: "rcam:gcode:custom-end",
  /** Whether exported G-code embeds a PNG part preview (`; thumbnail begin`). */
  gcodeEmbedThumbnails: "rcam:gcode:embed-thumbnails",
  /** Whether the machine has coolant (gates M7/M8 emission). */
  machineHasCoolant: "rcam:machine:has-coolant",
  /** Recently opened project list. */
  recents: "rcam:recents",
  /** Autosaved working document, restored on next launch. Only a small
   *  `{ name, savedAt }` POINTER lives here; the payload is in IndexedDB. The
   *  two move together — see the note in `storageMigration.ts`. */
  autosaveDraft: "rcam:autosave-draft",
  /** Last position and size of the tool library dialog. */
  toolLibraryDialogPosition: "rcam:tool-library-dialog-position",
  /** Last dragged position of the Insert (generator) parameter dialogs, shared by
   *  all of them: one floating panel, wherever the person keeps it. */
  generatorDialogPosition: "rcam:generator-dialog-position",
  /** Laser: the kerf width (mm) last typed into an Insert dialog, offered the next
   *  time. It is a property of the machine and the sheet, so it outlives the design. */
  laserKerf: "rcam:laser-kerf",
  /** Which toolpath-dialog sections have their advanced rows expanded, as a JSON
   *  array of section keys. Sticky because it describes how much CAM the PERSON
   *  wants to see, the same kind of preference as `uiScale` — someone who opens
   *  the Cut section's extra rows wants them on the next toolpath too, not to
   *  re-find the link each time. Per section rather than one global flag: the
   *  answer is rarely "all of it", and a single switch gives no clue what it
   *  turned on or where. */
  toolpathOpenSections: "rcam:toolpath-open-sections",
  /** Default canvas/stock settings for new projects. */
  defaultProjectSettings: "rcam:default-project-settings",
  /** Machine type picked for the most recent new project ("mill" | "laser"),
   *  remembered so the New Project dialog defaults to it next time. */
  lastMachineKind: "rcam:last-machine-kind",
  /** Counter for share-prompt throttling (show every Nth export). */
  sharePromptCounter: "rcam:share-prompt-counter",
  /** The last program that left the app, and when its part may be asked about, as JSON
   *  (core/partQuestion.ts). Holds the project's name, which is never sent. */
  partQuestion: "rcam:part-question",
  /** gSender base URL for the "Send to gSender" handoff (e.g. http://localhost:8000). */
  gsenderUrl: "rcam:gsender:url",
  /** ncSender base URL for the "Send to ncSender" handoff (e.g. http://localhost:8090). */
  ncsenderUrl: "rcam:ncsender:url",
  /** Chosen sender app for the export handoff ("gSender" | "ncSender" | "WebSerial" | "ask"). */
  senderApp: "rcam:sender-app",
  /** Baud rate for direct Web Serial / USB machine connection (default 115200). */
  serialBaudRate: "rcam:serial:baud-rate",
  /** Touch plate thickness (mm) for Z probing via Web Serial. */
  serialProbeThickness: "rcam:serial:probe-thickness",
  /** Probe feed rate (mm/min) for G38.2 probing. */
  serialProbeFeed: "rcam:serial:probe-feed",
  /** Maximum travel distance (mm) for Z probing before timing out. */
  serialProbeMaxDistance: "rcam:serial:probe-max-dist",
  /** Tile size and overlap for the stitch (tiled-output) dialog. Lived as a bare
   *  literal in `stitchDialog.ts` until the rename swept it in here. */
  stitchSettings: "rcam:stitch:settings",
  /** Finger Joint tool: the last-used settings, so the form opens on them (as Vectric's does). */
  fingerJointSettings: "rcam:fingerJoint:settings",
  /** Last sheet size, edge margin and options in the Re-nest dialog. */
  nestSettings: "rcam:nest:settings",
  /** How large the interface chrome is drawn ("normal" | "large" | "larger").
   *  A property of the PERSON at the machine, not of the machine or the design,
   *  which is why it sits outside both settings surfaces — see core/uiScale.ts. */
  uiScale: "rcam:ui-scale",
  /** How strongly the cuts show under the drawing, and whether picking a drawing tool
   *  turns the view back to straight down — see ui/cutsView.ts. */
  cutsView: "rcam:cuts-view",
  /**
   * rcamhub OAuth tokens (access, refresh, expiry) — see io/hubAuth.ts. The
   * refresh token rotates, so this is rewritten on every refresh.
   */
  hubAuth: "rcam:hub-auth",
  /**
   * Desktop app only: `{ checkedAt, latest, dismissed }` for the "a newer
   * version is available" notice — see io/updateCheck.ts. `checkedAt` spaces
   * the checks of an app left open a day apart; `dismissed` is the version the user said
   * "Later" to, so that version never nags again (a newer one still does).
   */
  updateCheck: "rcam:update-check",
  /**
   * `{ checkedAt, updates }` for installed plugins — see plugins/updates.ts.
   * `checkedAt` throttles the start-up check to once a day; `updates` lets the
   * Plugins dialog show what was found without asking GitHub again.
   */
  pluginUpdateCheck: "rcam:plugin-update-check",
  /**
   * `{ [commandId]: pluginVersion }`: the plugin selection commands the user has
   * agreed may read their selection, asked the first time each runs and again
   * after the plugin updates — see ui/pluginCommandDialog.ts.
   */
  pluginCommandConsent: "rcam:plugin-command-consent",
  /** `{ [commandId]: { [param]: value } }`: each plugin command's last values, offered next time. */
  pluginCommandParams: "rcam:plugin-command-params",
  /**
   * User interface language preference ("auto" | "en" | "es" | "fr" | "de" | "zh-CN" | "ja").
   * Defaults to "auto" (detected from browser / OS system locale).
   */
  locale: "rcam:locale",
  /**
   * The safety notice and disclaimer version this profile has agreed to. Holds the
   * notice's VERSION string, not a flag, so a changed notice is shown again — see
   * core/disclaimer.ts.
   */
  disclaimerAccepted: "rcam:disclaimer-accepted",
} as const;
