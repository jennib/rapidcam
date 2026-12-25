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
  drillTipThrough:
    "A drill ends in a point, so a hole is only its full width some way above where the drill stops. With this on, Depth is where the hole is still full width and the point goes below it. Use it for holes that go right through, with a spoilboard under the work.",
  startDepth:
    "Where the cut begins, measured down from the top of the stock like Depth is. Use it to machine into a floor an earlier toolpath already cleared — lettering on a pocket floor, say — so the tool does not waste its travel cutting air above it. 0 starts at the surface.",
  finishAllowance:
    "Material left for the finishing pass, so a roughing pass can cut fast without deciding the final surface.",
  finishPass: "A final light pass that shaves the surface to its finished size.",
  skipStockEdges:
    "For a part flush with a board already cut to size: the sides that lie on the board's " +
    "edge would be cut with the tool entirely in air, so they are left out, and the cuts " +
    "running up to them stop where the tool clears the board.",
  cornerOvercut:
    "Over-cut each inside corner (a pocket's corners, or the floor of a slot cut into a part's edge) with a dog-bone or T-bone, so a square-edged mating part seats despite the tool's corner radius.",
  cutDirection:
    "Climb cuts with the tool's rotation; conventional cuts against it. Climb leaves a cleaner edge on rigid machines.",
  rampAngle:
    "Descend into the cut along a slope instead of plunging straight down, to spare the tool. Empty uses a sensible default. A bigger angle is a shorter, steeper ramp. A profile with an arc lead-in goes in along the arc instead.",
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
  leadIn:
    "Ease onto the outline along a short line or arc instead of plunging straight onto it, so the entry does not leave a nick in the finished edge. None starts the cut right on the line.",
  leadOut:
    "Ease off the outline along a short line or arc after the last cut, instead of stopping on it, so the exit does not leave a mark where the tool lifts.",
  toolType:
    "The shape of the cutter. A flat end mill cuts outlines and pockets; a ball-nose has a rounded tip for smooth 3-D surfaces; a V-bit cuts a groove that widens with depth.",
  toolNumber:
    "The tool's number in the program (T1, T2…). Toolpaths with different numbers make the program change tool between them, so two different cutters must never share a number.",
  spindleSpeed:
    "How fast the cutter spins, in revolutions per minute. Too slow chatters and too fast burns; the tool library's value is a starting point.",
  safeZ:
    "The height the tool lifts to when it travels between cuts, measured above the top of the stock. Keep it above clamps and anything else that stands up from the work.",
  tabCount: "How many tabs, spread evenly around the outline.",
  tabSpacing:
    "Roughly how far apart the tabs are along the outline; a longer outline gets more tabs.",
  tabHeight:
    "How much material each tab leaves standing above the cut floor. Taller tabs hold the part better and take more effort to cut through when you free it.",
  tabRemovePass:
    "After the passes that leave the tabs, the tool goes round once more at full depth, like a finishing pass, and cuts each tab away as it reaches it, never deeper than the stepdown at a time. Nothing to chisel off or sand afterwards.",
  chamferWidth:
    "How wide the bevel is across the edge, measured on the surface. How deep the V-bit goes follows from its angle — see the line below.",
  bevelSide:
    "Which side of the line gets the bevel: inside the shape, outside it, or centred on the edge itself.",
  sharpenCorners:
    "Raise the V-bit tip into each sharp outside corner so the bevel meets in a crisp point instead of a rounded one.",
  vcarvePitch:
    "How far each pass steps inward from the last as the V-bit clears a wide area. Smaller gives a smoother floor and takes more passes.",
  reliefInvert:
    "Normally the darkest part of the picture is cut deepest. Tick this to cut the lightest part deepest instead — for a light subject on a dark background, say.",
  roughingPass:
    "A first pass with a bigger tool that clears most of the material quickly and leaves a little for the finishing tool. Untick it to carve with the finishing tool alone.",
  stepoverFraction:
    "How far the tool moves sideways between passes, as a fraction of its width: 0.4 steps over 40% of the cutter diameter each time.",
  skim:
    "What to flatten: the top of your blank, the machine's spoilboard (the sacrificial board under the work), or just the area inside a shape you draw, to bring a high spot down level with the rest. The blank and the spoilboard are different jobs with different zero points, so each is its own program.",
  faceRows:
    "Which way the back-and-forth passes run across the surface, along X or along Y. Running along the longer side makes fewer turns.",
  faceStayInside:
    "Keeps the cutter's edge inside the line you drew, as a pocket does. Unticked, the centre of the cutter runs to the line, so no lip is left where the high spot meets the rest — tick it when something taller stands right beside the area.",
  laserFeed:
    "How fast the beam travels while it burns. Slower puts more heat into the material, so it burns or cuts deeper.",
  laserPower:
    "How strong the beam is, as a percentage of the laser's maximum. More power burns deeper or darker; find the setting on a scrap of your material.",
  laserPasses:
    "How many times the beam repeats the same path. Several lighter passes can cut thick material more cleanly than one slow one.",
  kerf:
    "The width of material the beam burns away. The path is moved over by half of it so the finished part is the size you drew. Find it by cutting a test square and measuring.",
  airAssist:
    "Blows a jet of air along the cut to clear smoke and keep flames down. Switch it on if your laser has an air pump wired to the M8 command.",
  overscan:
    "Run-up past each end of a fill line, with the beam off, so the head is already at full speed when the beam fires. It stops over-dark edges. 0 turns it off.",
  lineInterval:
    "Distance between the scan lines of a picture. Smaller means finer detail and a longer job.",
  dotPitch:
    "Distance between dots along each scan line. 0 makes the dots square, the same as the line interval.",
  minPower:
    "Power for the lightest dot in a picture; Power is for the blackest. Raise it if the faintest tones are too faint to mark your material.",
  ditherInvert: "Burn the light areas of the picture instead of the dark ones.",
  tuftStitchSpeed:
    "How fast the gun travels while it tufts. Slower packs the stitches closer together; match it to how fast your gun stitches.",
  tuftRowSpacing:
    "The distance between neighbouring rows of yarn: the gauge. Closer rows make a denser pile and use more yarn.",
  tuftFillDirection:
    "Which way the rows run, in the design as drawn. Each row is stitched the way your machine allows: on a machine whose Y only climbs, upright rows always go bottom to top. With Turn in place on (Machine Settings), horizontal rows are the quickest: the gun runs back and forth without lifting.",
  tuftOutline:
    "Tuft around each shape before filling it, so the edge is crisp and the rows have a line to stop at.",
  tuftPause:
    "Stop before this toolpath so you can change the yarn. Untick it when this toolpath uses the same yarn as the one before it.",
  threadSize:
    "The size printed on the screw. M6 x 1 is 6 mm across with 1 mm from one turn to the next; 1/4-20 is a quarter inch across with 20 turns to the inch.",
  threadDiameter:
    "How wide the screw is over its thread. This is wider than the hole you make for it.",
  threadPitch:
    "The distance from one turn of the thread to the next.",
  threadDepth:
    "How far down the screw can go, measured from the top of the material. The tool itself goes a little deeper, so make the hole deeper than this.",
  threadHand:
    "Right-hand is the ordinary kind: it tightens clockwise. Left-hand is for the few parts that must not work loose the other way.",
  threadLarger:
    "If the screw is too tight, cut the thread this much larger across, and try again. Start with 0.05 mm.",
  threadPasses:
    "How many steps the tool takes out to the full thread. More steps are easier on the small tooth: use more in metal than in wood.",
  threadSpringPass:
    "Go round once more at full size without cutting any further out. A thin tool bends away from the cut, and this takes off what it left.",
  neckDiameter:
    "How wide the tool is just behind its tooth. The neck has to stay clear of the hole while the tooth cuts.",
  reach:
    "How far down the end of the tool can go before the thicker shank meets the top of the material.",
  tipFlat:
    "The width of the flat at the very tip of the tooth. Leave it at 0 for a tooth that comes to a point. The tool's maker gives it.",
  dragKnifeOffset:
    "How far the blade's tip sits behind the centre of the knife holder — the blade offset your knife's maker quotes. The holder is moved ahead of the tip by this much, so the tip follows your line and corners come out sharp.",
  dragKnifeAngle:
    "Corners at least this sharp get a swivel: the knife lifts to the swivel depth and the holder circles the corner so the blade turns before it cuts the next side. Gentler bends and curves are cut without stopping.",
  dragKnifeDepth:
    "How deep the blade cuts, measured down from the top of the material. For vinyl, just through the film and not the backing; for card or leather, the material's thickness.",
  dragKnifeSwivelDepth:
    "How deep the blade stays while it turns at a corner. Shallower than the cut, so the turn does not score the material — but still in it, because the blade needs the material to turn.",
  vcarveFlatDepth:
    "The FLOOR of a V-carve, not its cut depth. The bit follows the shape's own width — deeper where it is wide, rising to a point where it narrows — until it reaches this depth; everything wider than that bottoms out on a flat floor, cleared by the V-bit itself on rings at the V-carve pitch. 0 means no floor at all: every stroke runs to its natural point. Set a floor when the shapes are far enough apart that the point would otherwise run deeper than you want, or through the stock.",
} as const;
