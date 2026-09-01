/**
 * Central registry of every localStorage key the app uses.
 *
 * One place to see all keys (so two features can't silently collide) and the
 * only place key strings are written as literals — importing a constant instead
 * of retyping a string removes the "a typo creates a brand-new key" bug class.
 *
 * The string VALUES are frozen: changing one orphans existing users' saved data
 * (their old entry stops resolving). Only ever ADD entries here. The historical
 * inconsistency in the values (`rapidcam_` vs `rapidcam-` vs `rapidcam:` vs
 * `rcam-`) is preserved deliberately for exactly that reason.
 */
export const StorageKeys = {
  /** Analytics consent choice ("granted" | "denied"). */
  analyticsConsent: "rapidcam_analytics_consent",
  /**
   * Session-replay consent choice ("granted" | "denied"). Separate from, and
   * stricter than, `analyticsConsent`: replay records the actual on-screen
   * drawing (canvas pixels), so it requires its own explicit opt-in and
   * defaults off even when usage analytics is allowed.
   */
  analyticsReplayConsent: "rapidcam_analytics_replay_consent",
  /** Serialized user tool library. */
  toolLibrary: "rapidcam-tool-library",
  /** Saved reusable blocks (name + member snapshots in local frame). */
  blockLibrary: "rapidcam:block-library",
  /** Saved laser material recipes (power/speed/passes per material + job kind).
   *  Personal to the machine — never referenced by id from a saved .rcam. */
  laserPresets: "rapidcam:laser-presets",
  /** Post-processor for a spindle head. Stored per head type because machine
   *  type is a property of the DESIGN — one flat post would meet a laser
   *  design with a mill controller. Moved off the document in .rcam v3. */
  postMill: "rapidcam:machine:postMill",
  /** Post-processor for a beam head. See {@link postMill}. */
  postLaser: "rapidcam:machine:postLaser",
  /** Machine has an automatic tool changer (emit T/M6). Moved off the document
   *  in .rcam v3 — it is a router capability, not a property of a drawing. */
  hasToolChanger: "rapidcam:machine:hasToolChanger",
  /** Which axis word this machine's 4th axis answers to ("A" | "B"). */
  rotaryAxisWord: "rapidcam:machine:rotaryAxisWord",
  /** Chord tolerance (mm) for flattening arcs into a rotary wrap — a controller
   *  capability, so machine-wide rather than per design. */
  rotaryArcTolerance: "rapidcam:machine:rotaryArcTolerance",
  /** Machine travel envelope "WxH" in mm, or absent when the user hasn't said.
   *  Absent is the DEFAULT and must stay usable: requiring a bed size before you
   *  can draw is the setup friction this app exists to avoid. */
  machineBed: "rapidcam:machine:bed",
  /** Custom G-code program-start snippet. */
  gcodeCustomStart: "rapidcam:gcode:customStart",
  /** Custom G-code program-end snippet. */
  gcodeCustomEnd: "rapidcam:gcode:customEnd",
  /** Whether exported G-code embeds a PNG part preview (`; thumbnail begin`). */
  gcodeEmbedThumbnails: "rapidcam:gcode:embedThumbnails",
  /** Whether the machine has coolant (gates M7/M8 emission). */
  machineHasCoolant: "rapidcam:machine:hasCoolant",
  /** Recently opened project list. */
  recents: "rcam-recents",
  /** Autosaved working document, restored on next launch. */
  autosaveDraft: "rapidcam:autosave-draft",
  /** Last dragged position of the toolpath dialog. */
  toolpathDialogPosition: "rapidcam:toolpath-dialog-position",
  /** Last position and size of the tool library dialog. */
  toolLibraryDialogPosition: "rapidcam:tool-library-dialog-position",
  /** Default canvas/stock settings for new projects. */
  defaultProjectSettings: "rapidcam:defaultProjectSettings",
  /** Machine type picked for the most recent new project ("mill" | "laser"),
   *  remembered so the New Project dialog defaults to it next time. */
  lastMachineKind: "rapidcam:lastMachineKind",
  /** Counter for share-prompt throttling (show every Nth export). */
  sharePromptCounter: "rapidcam:sharePromptCounter",
  /** gSender base URL for the "Send to gSender" handoff (e.g. http://localhost:8000). */
  gsenderUrl: "rapidcam:gsender:url",
  /** ncSender base URL for the "Send to ncSender" handoff (e.g. http://localhost:8090).
   *  Value uses the legacy `rapidcam.` dotted prefix — preserved, do not "normalize". */
  ncsenderUrl: "rapidcam.ncsenderUrl",
  /** Chosen sender app for the export handoff ("gSender" | "ncSender" | "ask").
   *  Value uses the legacy `rapidcam.` dotted prefix — preserved, do not "normalize". */
  senderApp: "rapidcam.senderApp",
} as const;
