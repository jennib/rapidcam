/**
 * A plain-English glossary for the machining terms the toolpath dialog labels
 * use. Definitions surface as tooltips on the field's row via dialogDom.dField
 * and dialogDom.paramRow's `help` option.
 *
 * Kept to the terms a newcomer actually meets in the dialog — not the whole CAM
 * lexicon — and written in the same one-honest-sentence tone as opTypeInfo.ts.
 * A drift guard in test/camTerms.test.ts fails if a term here is not referenced
 * by a dialog field, so the table cannot quietly go stale.
 */
/**
 * The dialog's label for the steep-contour toggle, shared because the G-code
 * emitter quotes it: a relief skipped for want of that pass tells the user what
 * to tick, and a message naming a control that does not exist under that name is
 * worse than no message. One string, so the two cannot drift.
 */
export const STEEP_PASS_LABEL = "Contour the steep areas";

/**
 * The dialog's label for the v-carve depth field, shared for the same reason:
 * the help topic tells people this field is a FLOOR and that 0 turns it off, and
 * help naming a control that does not exist under that name is how the V-carve
 * topic came to advertise an "Enable 'Flat Depth'" checkbox that was never
 * built. One string, so the two cannot drift.
 */
export const VCARVE_FLAT_DEPTH_LABEL = "Flat depth";

export const CAM_TERMS = {
  depth:
    "How deep this cut finishes, measured straight down from the top of the stock — the same " +
    "datum Start depth uses, not relative to it. With Start depth left at 0 this is the whole " +
    "cut; set Start depth and the tool removes only the material between the two.",
  diameter:
    "The cutter's width. Larger tools clear material faster but cannot reach into tight corners.",
  stepdown:
    "How deep the tool cuts in each pass. Smaller steps are gentler on the tool but take more passes.",
  stepover:
    "How far the tool moves sideways between passes when clearing an area. A smaller step overlaps more and leaves a smoother floor.",
  plungeRate: "How fast the tool drives straight down into the material.",
  feedRate: "How fast the tool moves sideways while cutting.",
  peckDepth:
    "Drill in short plunges, retracting between them, so chips clear and the bit stays cool. 0 drills in one go.",
  startDepth:
    "Where the cut begins, measured down from the top of the stock like Depth is. Use it to machine into a floor an earlier toolpath already cleared — lettering on a pocket floor, say — so the tool does not waste its travel cutting air above it. 0 starts at the surface.",
  finishAllowance:
    "Material left for the finishing pass, so a roughing pass can cut fast without deciding the final surface.",
  finishPass: "A final light pass that shaves the surface to its finished size.",
  cornerOvercut:
    "Over-cut an inside corner (a dog-bone or T-bone) so a square-edged mating part seats despite the tool's corner radius.",
  cutDirection:
    "Climb cuts with the tool's rotation; conventional cuts against it. Climb leaves a cleaner edge on rigid machines.",
  rampAngle:
    "Descend into the cut along a slope instead of plunging straight down, to spare the tool. Empty uses a sensible default.",
  tabs:
    "Small bridges left uncut so the part stays attached to the blank until you snap it free. " +
    "Tab width is the span the cutter rides over, and it takes its own diameter out of that — " +
    "so the tab must be wider than the tool, or nothing is left.",
  perforate:
    "Short beam-off gaps along the cut instead of one continuous line — a dashed tear line, " +
    "or a few wide gaps to hold a freed piece in place until you snap it out. Unlike a mill " +
    "tab, the gap you set is the gap (and the bridge) you get — a beam has no radius to eat " +
    "into it.",
  vAngle:
    "The included angle of a V-shaped cutter — it sets how wide a V-carve groove opens for a given depth.",
  vcarveFlatDepth:
    "The FLOOR of a V-carve, not its cut depth. The bit follows the shape's own width — deeper where it is wide, rising to a point where it narrows — until it reaches this depth; everything wider than that bottoms out on a flat floor, cleared by the V-bit itself on rings at the V-carve pitch. 0 means no floor at all: every stroke runs to its natural point. Set a floor when the shapes are far enough apart that the point would otherwise run deeper than you want, or through the stock.",
} as const;
