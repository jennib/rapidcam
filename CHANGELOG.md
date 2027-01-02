# Changelog

All notable changes to RapidCAM are documented here. The product was called
**rcam** from 2026-09-08 to 2026-09-24 (releases 1.10.0 – 1.12.0); entries name
it as it was called when they shipped, and are left that way deliberately — a
changelog is a record of what was released.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

---

## [Unreleased]

Please export these jobs again: finishing passes of reliefs, from a picture or a 3D model.

### Fixed

- **The slopes of a relief are no longer left too thick.** The finishing pass kept the bit too high on sloping ground. With a 3 mm ball-nose and rows 0.6 mm apart it left up to 0.5 mm of wood on a 45° slope, and now leaves about 0.2 mm on a carving 20 mm deep, half of which is the ridge that bit always leaves between two rows there. Shallower carvings come out closer still. Cutting takes as long as before.
- **The cusp height now says what it is for.** The figure in the toolpath dialog and in the G-code is the ridge between two rows on flat ground. On a slope the ridge is taller, and both now say how tall it is at 45°.

## [3.6.0] — 2027-01-02

Reliefs are finished all over, toolpaths can be changed right in the list, and a picture or a 3D model arrives with its toolpaths. Please export these jobs again: reliefs with a roughing pass.

### Added

- **Change a toolpath without opening it.** Click a toolpath in the list and its tool, depth, stepdown and feed are right under the list, ready to type in. Hold Ctrl or Shift to pick several: what you type goes to all of them. The drawing follows as soon as you press Enter, and Undo takes it back. Drag the right-hand column wide and every toolpath has its own boxes on its own line. Type Through as the depth to cut all the way through the stock, also when its thickness changes later.
- **An end mill on a Drill toolpath does the sensible thing.** Holes wider than the end mill are then cut to the size drawn, as a Profile (inside). Holes of its own size stay drilled.
- **A 3D model or a picture arrives ready to cut.** Import an STL, or a picture you want carved, and its toolpaths come with it: roughing, finishing and, for a model, the cut-out on tabs, in the order they have to run. Press Generate G-code to see it cut. Clear the boxes in the import dialog if you only want the model. On a laser it is engraved instead.
- **Importing a 3D model checks your stock.** When the model is taller or wider than the stock, the import offers stock it fits in, with 2 mm left under it so that the tabs have wood to stand in. In an empty drawing that is done for you. In one with work on it you decide.
- **A 3D model that fills its own box can be cut out too**, along its edges. There was no cut-out for those.
- **RapidCAM asks how your part came out.** The next time you are back after an export, a small card asks whether the part came out right: Yes, Not quite or Not cut yet. If something went wrong you can say what. It asks now and then, not after every export, and you can close it. The answer goes out with the usage analytics, without your drawing or its name. With analytics off it does not ask.

### Changed

- **One button for your files on the start screen.** Open or Import a File takes a project, a picture, a 3D model, an SVG or a DXF. Closing the file picker leaves you on the start screen.
- **Apply tells you what to click when nothing is picked**, in your own language. A pocket with no area picked is no longer added as a toolpath that cuts nothing.

### Fixed

- **A carved part is no longer cut free before it is carved.** A relief added after the cut-out went after it in the list, and the check before export did not notice.
- **A relief with a roughing pass is finished all over.** After roughing, the finishing pass left out everything above a certain depth. The steps of the roughing bit stayed in the part: on about a quarter of an ordinary 3 mm picture, more on a deeper one, and on the whole surface of some tall models. The 3D preview showed it smooth. **If you exported a relief with a roughing pass from version 1.9.0 or later, export it again.** Its finishing takes longer now, because it cuts what it used to leave out.
- **Roughing a relief keeps clear of narrow raised detail.** A line or ridge 1 to 2 mm wide was averaged with the low ground beside it, and roughing could cut the top off it. Export these again too.
- **A toolpath you drag up or down the list stays in your hand.** It could slip back to where it was when the time of a toolpath arrived during the drag, which happened most on long jobs.

## [3.5.0] — 2027-01-01

Copies in a pattern follow their master, sums are read in inches in an inch drawing, and many cutting fixes. Please export these jobs again: designs with patterns, finger joints, pockets cut with two bits, and jobs exported as tiles.

### Added

- **Copies in a linear or circular pattern follow their master.** Change the master and every copy changes with it. Right-click a copy to edit the master, to make that copy independent, or to leave it out. You can also choose which toolpaths repeat, and whether the pattern is cut by toolpath, by copy or by tool.
- **Variables can be plain numbers.** Set a variable to Number when it is a count or a ratio, so that 2 stays 2 in a drawing in inches.
- **Constraints can use the sides of a rectangle, and a gap can be zero.**
- **A banana for scale.** The 🍌 button under the drawing lays a life-size 3D banana on the material, 180 mm (about 7 in) long. Drag it to where you want it. It stays solid wherever the Show cuts slider is, so you can see it in the drawing too. Press the button again to take it away. It is only there to look at: it is not saved in the design and is never cut.

### Changed

- **Sums are in inches in an inch drawing.** `20 5/8 + 1/2` is 21 1/8 inches, and `23-5/16` is 23 and 5/16. This goes for dimensions, toolpaths and their feed rates, Properties, the part generators, pattern spacing and the Variables panel. Plain numbers in a sum used to count as millimetres, so `20 + 1/2` made a part 20.5 mm long and a depth of `1/8 + 1/16` cut 0.19 mm deep, without a warning. Formulas in designs you already have keep their sizes, and now show the `mm` they always meant when you open them.
- **Pattern spacing is in the drawing's unit.** In an inch drawing the spacing boxes read and showed millimetres, so `2` put the copies 2 mm apart. They now work in inches, and the label says so. Patterns you already have keep their spacing.
- **A variable you name from an angle is a Number.** Typing `lean=30` into an angle made a length that held 30.
- **Measurements are easier to read.** The Measure tool shows the distance large, in white on a solid dark label, with the X, Y and angle on a line below it. The values that Offset, Fillet, Chamfer and the other tools show while you draw are bigger and clearer too.
- **A toolpath on a patterned shape cuts the copies of that shape only.** It used to cut every shape in the pattern, so a groove's pocket also cleared the whole outline of the part. A toolpath with picked areas now repeats on every copy, unless you turn off Follow pattern.
- **Designs you already have keep cutting what they did.** A shape that no other toolpath cuts stays with the toolpath that used to cut it, and picked areas stay where you picked them. Copies that you left behind when you moved their master stay where they are until you regenerate the pattern. Between 30 December and this update, rapidcam.app did not do this. If you exported G-code there from an older design with a pattern, please check it.

### Fixed

- **Straight walls are cut where they are drawn, to a thousandth of a millimetre.** Toolpaths were rounded to 0.01 mm, wall by wall, so the clearance of a finger joint could come out up to 0.03 mm (about 0.001 in) more or less than you asked for. This goes for profiles, pockets, rest passes, V-carving and laser cuts, and for shapes made with Offset, Union, Subtract and Intersect. G-code you already exported does not change: export it again to get this.
- **A slot as wide as the bit is always one pass down its middle.** One a few thousandths of a millimetre wider, or at an angle, could be cut twice at every depth, and the pass could be 0.03 mm off the middle. It also gets the finishing pass and the Dog-bone or T-bone corners you ask for, which it used to go without, and the bit ramps in along the slot.
- **A narrow arm of a pocket is cut when it is as wide as the bit.** The bit cleared the wide part and left the arm at most angles, with a warning. The same goes for a slot between two wide parts, and for the bar across a ring-shaped slot. An L-shaped or T-shaped slot was cut, but the warning said that it would be left.
- **A pocket cut in rows is no longer left out when it is only a little wider than the bit.** Nothing was cut and nothing said so, while the preview showed the cut.
- **The bit no longer spirals in one spot for thousands of moves.** It did in a hole a few hundredths of a millimetre wider than the bit, and in the middle of some square pockets.
- **The program, the preview and the warning agree about holes close to the bit's size.** A hole could be cut while the warning said that the toolpath would be empty. A hole exactly the bit's size is not cut by a pocket, and the warning says so: use a drill. That was so for a round one; a square one was cut. A round hole cut with tabs could look uncut in the preview while the program cut it.
- **A second pass with a smaller bit goes only where wood is left.** After a pocket cut with a bigger bit, it also ran along walls that were already finished, on almost any pocket drawn at an angle. It now goes to the corners and the narrow places, and in our tests its path was a fifth shorter.
- **A second pass with a smaller bit takes all the wood the bigger bit left.** A slot or an arm as wide as the smaller bit was not cut at all, and the program said that there was nothing left to do. Some wood could also stay where the bigger bit only just fits, or where the way past an island gets too narrow for it. A round hole of the bigger bit's own size was left by both. If you cut such a pocket with two bits, export the G-code for both again.
- **A second pass no longer cuts a slot again that the bigger bit has cut.** It only goes to the slot's corners.
- **A round hole with no room for its finishing allowance is roughed to size, pass by pass.** When the allowance was all the room there was, the program told the machine to cut a circle of no size, or to spiral on one spot for thousands of moves.
- **Exporting a pattern that lost its boundary says what to do.** The button did nothing.
- **Dragging a linked copy says why it does not move.** It said that the drawing was fully constrained.
- **Shapes that are fixed stay put** when you rotate, scale or align a selection that holds them.
- **A part you edit to need another cut gets its toolpath.** When you change a drawer from finger joints to rabbets, the Edit dialog offers **Create toolpaths** for the new cuts. Before, no toolpath was made for them. The same goes when an AI assistant changes the part in the desktop app.
- **A toolpath stays with its own part.** When an edit left a part's toolpath with nothing to cut, another part's new shapes could take it, with its bit and feeds.
- **A pattern made smaller keeps its toolpath.** A toolpath that followed the pattern by one of the removed copies now cuts the master instead, so it goes on following the pattern.
- **An alarm or restart during the last moves is an error.** A job sent from RapidCAM could be reported as finished although the controller had stopped with an alarm or restarted.
- **Export as tiles keeps slopes that start or end at the surface.** The first stretch of a ramp from the surface was left out, and so were points at the corners of a chamfer.
- **Export as tiles refuses lines that it cannot follow.** A custom program block could hold a move in inches, a relative move or a cut with a comment after it, which was then left out of the tiles or put in the wrong place. The dialog now names the line.
- **The check before export reports a custom program block that leaves inches or relative moves on.** Every toolpath after it would be cut at the wrong size or in the wrong place. It also warns about a cut made while one of them is on.
- **A rotary job goes back to feed per minute at the end of the program** also when your own end code ends it with `M2` or `M02`. The machine could be left in inverse-time mode.
- **`-0 1/4in` keeps its minus sign.**
- **An SVG file that gives only its height keeps its shape.** The height was scaled and the width was not, so the drawing came in stretched.
- **Chained powers such as `2^3^2` are read,** from the right. They were refused.

## [3.4.0] — 2026-12-27

A Drawer Designer, and many fixes to what a program cuts. If you have a tiled or two-sided job, or one with hidden shapes, please update and export its G-code again.

### Added

- **Drawer Designer.** Insert ▸ **Drawer Designer** draws a drawer box that fits a cabinet opening. Type the opening and the room your slides need, and pick the corner joint: finger joints, rabbets, or marks for a pocket-hole jig. The bottom sits in a groove and can be a thinner board. The dialog says how big the drawer is, inside and outside. If a variable or the stock changes to a size no drawer can be made at, the drawer stays as it was, and a notice and the check before export say so. Not yet cut on a real machine.

### Fixed

- **The check before export follows round cuts all the way round.** It looked only at where an arc starts and ends, and a full circle ends where it starts. So a clamp under the far side of a circular cut, a circle that ran off the material, or one too big for the machine's travel could go by without a word. All three are reported now. If you cut circles close to clamps, open the job and check it again.
- **A tiled job goes down at the plunge rate everywhere.** After each holding tab, the bit went straight down at the cutting feed, often three times too fast. A tile that starts in the middle of a cut that ramps in could go in too fast as well. Each part of a cut now has the same speed as in the untiled job. Export tiled jobs again.
- **A file that cannot be opened leaves your project alone.** Part of the broken file could end up in the project that was open, with nothing to undo, and the next save wrote the mixture over your file. Now the project, its undo steps and its file stay as they were.
- **A save writes the project it was started for.** If you opened another project while an autosave was still waiting, the new one could be written over the old one's file. And what you drew while a save was still writing was marked as saved. It stays marked as unsaved now.
- **DXF ellipses come in at the right size and place.** They ignored the file's unit and the block they were in, so an ellipse from an inch drawing was 25.4 times too small.
- **SVG shapes sized in inches, millimetres, points or percent come in at that size.** Only the number was read, so a rectangle 1 inch wide could come in 1 mm wide.
- **Tool changes and job completion wait for a fresh Idle report.** When RapidCAM sends a job, it could ask for the next bit or report the job finished while the machine was still moving. It now waits for the controller to report Idle after acknowledging the last command. If no status arrives, RapidCAM warns you and keeps waiting. You can press STOP to end the job. The tool change prompt also shows the size of the bit now.
- **A job ends when the connection does.** A job waiting at a tool change, or paused, could go on after you disconnected and connected again, and send its remaining lines. It ends with an error now, and has to be started again.
- **Rotary jobs leave `G53G0X0Y0` alone.** A machine position in your own start or end code was turned into a rotation when it was written without spaces.
- **Air assist works on a Score** on a laser. The form offered it, but the program never turned the air on.
- **Two-sided jobs with finger joints cut side B correctly.** The fingers of the turned-over panel were cut into the wrong edge. If you have such a job, export it again.
- **Finger joints stay when their two panels are on different sheets.** The edge was cut plain. The same happened to one part cut again. Export those jobs again.
- **Registration pin holes use a bit that can make them.** After a drill narrower than the pins, that drill was moved round in circles like an end mill. Now an end mill from another toolpath on the top side bores them, and if there is none, you get a warning.
- **The check before export looks at each side of a two-sided job by itself.** A pocket in one face counted as material already gone from the other, and the extra depth of the pin holes was allowed to every toolpath on that side, so one that cut too deep was not reported.
- **Two-Sided Setup works in inches in an inch project,** where 0.25 meant 0.25 mm. Opening it and pressing Save no longer moves pins that you have placed.
- **A hidden area is not cut.** If you hid a shape or its layer after picking the area for a Pocket, V-Carve, Inlay or Facing, the check said it was not cut and the 3D view left it out, but the program cut it. Now it is left out of the program too. An island that you hide is kept: in some older files it was cut away. If a job has hidden shapes, export it again.
- **Round profiles follow the cut direction.** Climb and Conventional gave the same path round a circle, always clockwise. Inside a circle Climb now runs the other way, and so does Conventional outside one.
- **Round profiles have their leads.** Lead-in and Lead-out were left out on a circle without tabs. A straight lead inside a circle would cut into the part, so that one is still left out, and the program says so.
- **A rest pass cuts a round pocket that the bigger tool could not enter.** If the pocket was exactly as wide as the bigger tool, both toolpaths skipped it.
- **Each board keeps its own tab and lead sizes.** When they follow the thickness of the stock, making the program for a thinner board changed them in your drawing too, and in its undo steps.
- **Two different tools with the same number are always reported.** Drills with different points were not. Two tools from your library were missed when another toolpath with that number had its tool typed in by hand.
- **An SVG file with a size and no viewBox comes in at the size a browser shows.** Its plain numbers were read as millimetres, so 96 pixels came in 96 mm wide instead of 25.4 mm. If you scaled such a file down yourself after importing it, you no longer have to.

## [3.3.0] — 2026-12-27

See the cuts in the drawing, and finger joints that are cut clean into their corners. If you cut finger joints, please update and export their G-code again.

### Added

- **See the cuts in the drawing.** A slider under the drawing, **Show cuts**, brings in the material under your lines, with the cuts your toolpaths make in it. All sheets of a nested job show at once. Press **Y** to go between 0% and your last setting. It is off until you use it, and where you leave it is saved with the design. The toolpath you pick in the list stays in view over the material, also at 100%. When you pick a drawing tool, paste or insert something, the slider comes down to 25% so that you can see your lines.
- **Turn the drawing and the material together.** Drag with the right mouse button to see how deep each cut is, or drag the small X Y Z axes beside the slider. Clicking the axes takes you back to the top view. You can still select, pan and zoom at an angle. Picking a drawing tool turns the view back by itself; **View ▸ Top View When Drawing** switches that off.
- **Simulate plays in the drawing.** The button is beside the slider. You can turn, pan and zoom while it plays, go to any toolpath from the list, and drag the time line both ways. The slider has a setting of its own while it plays: 100% until you change it, and saved with the design too.
- **Side B in the drawing.** A job cut from both faces has a button for each. Side B turns the drawing and the part over, as you will on the machine.
- **Round stock rolls up.** A rotary drawing shows its cuts unrolled. Turn the view and it rolls up into the bar.
- **Finger Joint Fit Test.** Insert ▸ **Finger Joint Fit Test** draws pairs of boards with a finger joint between them. You set the smallest clearance, the largest and the step, and each pair has its clearance cut into it. Cut it the way you cut your joints, and the first pair that goes together by hand is your Joint clearance. The Fit Test Coupon could not tell you that for a finger joint, because only its slots are cut. Not yet cut on a real machine.
- **Cut out a finger joint's parts from the joint itself.** With a joint selected, the Finger Joint form has a button, **Cut out these 2 parts**. It adds a toolpath that goes around them, all the way through the material, with tabs, and with the end mill from your library that fits the joint. It is an ordinary toolpath that you can change, and it follows the joint when you change that. Parts that a toolpath cuts out already are left alone, and the form names that toolpath.

### Changed

- **A pass that is too deep for the bit is questioned even with no material chosen.** Before, only a job with a material was checked. Now a pass deeper than is published for that bit in any material gets a warning before you export, and choosing your material sets a tested depth. Opening a design does not raise it.
- **The toolpath list is easier to read.** Each toolpath is two lines: its name, then the tool, how deep it cuts and how long it takes. The depth says what it is, such as "11 mm deep", instead of a bare "-11.00". The badge has the colour of the toolpath's path on the drawing. The buttons show when you point at a row or click it, and a double-click opens the toolpath. What a toolpath cuts is in its tooltip.
- **Generate G-code and Send to machine stay in view** at the bottom of the Toolpaths panel, and + Add Toolpath at the top, however long the list is. Above Generate is the job's total: toolpaths, tools and estimated time.

- **Adding or editing a toolpath no longer puts a window over the drawing.** The form opens in the Toolpaths panel, in the place of the list, with Cancel and Apply always in view at the bottom. It goes with the panel, also when that floats or is docked on the left. You can look something up on the Design tab and come back to it. The column is a little wider while the form is open, and if that would push part of the drawing out of view, the drawing is fitted until you close it.
- **Layers and the Design Tree are one list,** in the Design panel. A layer is one line there; its arrow shows what is on it. A layer's ⋯ button has the actions that were behind a right-click, and rename, workholding and delete. **Ctrl+B** moves the list to the left of the drawing with everything unfolded, and back.
- **The fields in Properties line up,** and each group folds with a click on its title. A folded group stays folded. The layer of a shape is a field like the others, a rectangle's size is called Width and Height, and an empty panel takes little room.

### Removed

- **The separate 3D preview and its 3D button.** Everything it did is in the drawing now. The red lines it laid over a laser drawing are gone too: the toolpath lines and the burn show the same.

### Fixed

- **Changing a generated part no longer gives a toolpath the wrong shape.** With a sliding-lid box, changing the thumb pull from a hole to a recess gave the recess the hole's toolpath, which would have cut it through the lid. The recess now waits for a toolpath of its own, and the checks before export name the hole's toolpath as one with nothing to cut. If you made that change to a box, look at its toolpaths before you cut it. A living hinge's slits also stay in their toolpath when you change the pattern. They used to drop out of it.
- **Finger joints close when the corner relief is the size of the bit.** That is how a joint in inches comes: a 1/16" relief for a 1/8" bit. The bit stopped short of the corner and left about 0.13 mm (0.005") of wood in it, as much as the clearance, so the joint had to be forced or stood a little proud. The bit now goes all the way in. If a joint was too tight at the corners, export its G-code again.
- **Both parts of a finger joint always have the same number of fingers and slots.** Edges that differed by less than a thousandth of a millimetre could get seven on one part and six on the other.
- **A finger joint that would cut its part in two is not drawn, and says why.** It is one that comes out through the far side of a narrow part, runs into another joint on it, or whose T-bone reliefs meet inside a finger and cut it off.
- **A toolpath that cuts a finger-jointed part on its line or inside it is questioned before you export.** Its fingers would be too narrow and its slots too wide. **Cut out these parts** no longer takes such a toolpath for one that has cut them out.
- **The Finger Joint form shows small sizes in full.** 1/16" is 0.0625, where it was 0.063, and pressing Enter in a field you did not change no longer rounds the size.
- **A finishing pass now works on finger joints with corner reliefs.** It is meant to leave a little wood on the walls and skim it off in a last light lap. On a part with reliefs, RapidCAM cut straight to size instead, and only a comment in the G-code said so. The reliefs are now cut pass by pass with the rest, and the walls keep their allowance for the last lap.
- **The Finger Joint tool changes the joint you have.** With no joint selected, its settings are only for the next joint, and nothing said so: ticking **Allowance = project's joint clearance** looked as if it had worked, and the joint kept its old fit. When a drawing has one joint, opening the tool now selects it. When it has several, the panel says to click the one you want to change.
- **A reversed finger joint has its clearance the right way round.** After **Reverse Direction**, the clearance made the fingers wider and the slots narrower, so the parts were too tight by the amount that should have been room. Joints that are not reversed were right. A design with a reversed joint is put right when you open it; export its G-code again.
- **A finger joint that cannot be drawn now says so in the drawing, and in the toolpath form.** Its edges were left plain without a word until you exported. They are now marked in red with the reason beside them. When the sheet is too thin for the joint's corner relief, that is what it says, with the thickness it needs. It used to blame the fingers and gaps.
- **A Dog-bone or T-bone corner overcut no longer cuts into a part whose corners are already relieved.** With it on for a finger joint that has its own corner relief, the program drove several millimetres into the fingers at every inside corner. It now cuts only into corners that the drawing has. The 3D preview had the same fault. If you exported such a job, export it again.
- **A finger joint without corner relief, or with one too small for the bit, is not reported when the toolpath's own Corner overcut clears the corners.** A relief just under the bit's size, such as R1.5 for a 1/8" bit, now gets that overcut too. It was left out there, and some wood stayed in the corners.
- **A finger joint's tight corner relief is named when you make the toolpath.** The form said that the features were too narrow and that you should widen them, when the fingers were fine. It now says to set the Relief radius, and to what. The number it gives is one that works: 1.59 mm for a 1/8" bit, where it was 1.587. The warning goes away as soon as you change the joint beside the form.
- **A new finger joint in a millimetre project lets a 1/8" bit into its corners.** Its relief starts at 1.6 mm. It was 1.5 mm, which is too small for that bit. Joints you already have are not changed.
- **The simulation puts a drill over its hole.** It was drawn far off to the side.
- **The simulation of a large sheet cuts in the right place.** On a sheet too big for the finest grid, such as a full 4 × 8 ft one, it played the cuts at the wrong size.
- **Laser cuts are shown where the beam goes.** The 3D preview moved them by the wrong amount: it did not use the kerf, or a kerf set on the layer.
- **The button that hides a toolpath's path can be seen.** It was in the list without a picture on it.
- **The stock size on the Design tab is in inches in an inch project.** It always showed millimetres.

## [3.2.2] — 2026-12-26

Cuts stay out of the part, and lasers switch off between shapes. If you use adaptive pockets, or a laser on Marlin or LinuxCNC, please update.

### Fixed

- **A toolpath of a type RapidCAM does not know is no longer cut as a profile.** A file written by an AI assistant can have one ("facing" where the format says "face"), and so can a design from a newer RapidCAM. It was posted as a cut around the shape, without a warning, and the Toolpaths panel could not show it. Now it is left out of the program, the checks report it as an error, and the panel lists it so that you can pick a type or remove it.
- **Generate G-code no longer fails on a large adaptive pocket.** It stopped with an error once a toolpath came to about 120,000 lines, which a 300 × 200 mm pocket, 10 mm deep with a 6 mm bit, already does.
- **Photos can be engraved on a Ruida laser.** The export failed on anything but a very small picture, and on large fine fills.
- **Export as tiles works with Z zero on the machine bed.** It said there was nothing to cut. If the cut went a little past the board, it was worse: the tiles held only that last pass, so the bit would have gone down through the full thickness in one go. Registration holes now start from the top of the board there too.
- **Export as tiles no longer fails on a large relief.**
- **A Marlin or LinuxCNC laser no longer burns a line between shapes.** On these two the beam stays on until the program switches it off, and the program did that only at the end of each toolpath. So it could burn from where the head stood to the first shape, and from each shape to the next. It is now off for every travel move, and for the run-up and run-down of a fill or a picture. GRBL and Smoothieware programs were right and have not changed.
- **Ellipses and closed Pen curves can be cut like any other shape.** Profile, Pocket, V-Carve and Inlay refused them. Chamfer, and Engrave and Score on a laser, took them and then cut nothing.
- **A toolpath that cuts nothing is named before you export.** A pocket on an open line, for example, was left out of the program with no warning.
- **Fewer needless lifts in a pocket.** Stepping out to the last ring, the cutter often lifted, ramped in again and repeated a lap, depending only on where the pocket was drawn.
- **A round hole that is already clear is not cut again.** A second pass with a smaller bit could go round a hole the bigger one had finished.
- **Pockets cleared in rows no longer cut through the part.** Where a pocket steps in or splits into two arms, the cutter went straight from one row to the next, through whatever stood between them: up to 18 mm of it on a U-shaped pocket. It now follows the wall, or lifts. The 3D view draws the rows and not the moves between them, so it looked right there.
- **Adaptive pockets post arcs a controller accepts, and stay out of the part.** About one arc in three was written from the wrong starting point, and GRBL stops on an arc like that (error 33). The moves between rings also went straight through islands and corners. Programs for adaptive pockets are longer now, because the missing moves are in them.
- **A notch exactly as wide as the bit is cut.** A profile went past it without a word, so **Cross-Lap Boards** at their usual sizes (6 mm board, 6 mm bit) came out with no slots.
- **A finishing allowance no longer sends the last lap through solid wood.** A notch only a little wider than the bit was skipped while roughing, and the finishing lap then took it at full depth in one go. It is now cut in the same steps as the rest, without the allowance.
- **A lead-in or lead-out no longer cuts into the part.** It was cut at the length you asked for even where there was no room: up to 4 mm into the far side of a slot, into the wall of a round hole, or into the next part on the sheet. It is now shorter there, or left out, and the program says so.
- **Tabs on gears and other toothed parts are still there at the end.** A tab that fell between two teeth was cut off again as the cutter came back out of the gap. It now moves along to where it stays. In a small hole, four tabs could meet, and the cut then never went through; there are now as many as fit.
- **Parts that share a cut line keep each other's tabs at the corners too.** With parts of different sizes one bit apart, a part whose corner came half way along its neighbour's tab cut that tab off on the way round.
- **A pocket's finishing lap is fed down.** It dropped to full depth at travel speed, right beside the wall it was about to cut.
- **The finishing lap round an island stays off the wall.** With less room between island and wall than the bit is wide, the lap round the island cut into the wall. In a toolpath with several pockets, it also went round islands of pockets that were not cleared yet.
- **Box parts no longer overlap.** The Finger-Joint Box, Closed Box and Sliding-Lid Box drew their panels on top of each other when the box was deeper than it was long.
- **Join keeps curves curved.** Joining curves drawn with the Bezier tool, or brought in from an SVG, made them straight lines between their ends. In a shape that closed, the last curve lost half its bend.
- **Flattening a drawn area stays inside the line.** With "keep the edge inside the line" on, the cutter went straight from one row to the next at depth, across any notch in the shape or hole in it. It now follows the edge, or lifts.
- **Flattening a shape with a sharp tip** no longer posts tens of thousands of tiny moves, or fails.
- **Union merges shapes whichever way round they were drawn.** When one ran clockwise and the other did not, the part they share was cut out instead. Subtracting two overlapping shapes had the same fault.
- **Join leaves a closed outline closed** when a loose line touches its corner.
- **Arcs in an exported SVG are exact.** Rounding moved the round end of a slot by up to 0.06 mm, and could leave an outline open when the file came back in.
- **Extending an arc never shortens it.** With nothing in the gap to extend to, it jumped to a line it already crossed and lost everything past it. It now says there is nothing to extend to.
- **Trim says why when it can't.** Clicking a closed shape that is crossed at only one point did nothing, without a word.
- **Pieces and copies stay on their layer.** With another layer active, trimming a line in two put one half on that layer, and so did Explode, Join, Mirror, patterns, Fillet and Chamfer. In construction mode the piece also became construction, so it was no longer cut.
- **Mirror keeps rounded and cut corners** on polylines; the copy came out with sharp ones. A mirrored clamp keeps its height.
- **A dimension on a trimmed arc or curve** stays at the end it was on.
- **Opening another project asks about discarding only when there is something to lose.** It also asked about a drawing you had just saved, or opened and not touched.
- **The drawing check stops reporting cuts that are right:** the reliefs in a pocket's corners, tabs on parts with joints, and islands you marked in the toolpath.
- **Text and layer names survive an SVG or DXF export.** A layer name with a quote mark or < in it made an SVG that opened empty. Text went into an SVG on one line, not centred, in a font other programs do not have; it now goes as the shapes you see, as it already did in a DXF.
- **The 3D view shows every cut of a profile with a finishing lap.** The roughing laps, which run a little farther out and have lead-ins of their own, were missing, and a curved lead-out was drawn at the wrong size. Where two parts share a cut line, it showed their tabs cut off; they stay.
- **The 3D view shows the whole stock when it opens.** Beside the drawing, both ends were out of sight.

## [3.2.1] — 2026-12-25

The desktop app can open and save files again.

### Changed

- **Suggest Toolpaths puts holes of one size in one toolpath.** A plate with four 5.5 mm holes got four identical drill toolpaths to go through; now it gets one, called "4 holes ⌀5.5 — Drill". All drilling comes before any part is cut free.

### Fixed

- **The desktop app can open and save files again.** File ▸ Open said "Could not read the file", and Save As said "Write permission for this file was not granted". The refused save also left an empty file behind, even where you had picked a file with work in it. The desktop app was turning down its own request to use the file you had just picked, in every version from 2.8.0 to 3.2.0. The website was not affected, nor were files opened by double-clicking them. A Save As that fails for any other reason now also leaves the project on the file it was on.
- **Text with a line break stays inside its comment in the G-code.** A program prints the job's name and notes, each toolpath's name, and the words of any text whose font is not loaded. If one of those held a line break, the rest of the text landed on a line of its own, where the controller would try to run it as a command. The likely way to meet it was text of two or more lines in a font the computer does not have. Everything printed in a comment is now kept on one line, for mills, lasers and tufting machines.
- **The drawing check finds toolpaths with a dash or ⌀ in their name.** With **Check cuts against the drawing** on, toolpaths made by Suggest Toolpaths, Hardware Holes and the box tools were reported as "not in the program" and were not checked at all.
- **Dialogs open in the middle of the window again.** Machine Settings, AI Assistant, Suggest Toolpaths, Save to rcamhub, Share, Send Feedback, Privacy and About opened stretched down the top left corner. The Suggest Toolpaths list also reads from the left now, with its tick boxes in a line.
- **Every category in the Help guide can be clicked.** Most of them were past the edge of a row that did not show it could scroll.
- **Names are no longer cut off.** The list of toolpath types shows each name in full in every language, and in German a size that follows Project Settings no longer runs off the edge of the Insert dialogs.

## [3.2.0] — 2026-12-25

RapidCAM can now cut threads, and it tells you when a job's tool no longer matches your Tool Library.

### Added

- **Threads a screw turns straight into.** A new **Thread** toolpath cuts an inside thread with a single-point thread mill: M4 to M12, #8-32 to 1/2-13, or your own diameter and pitch, right- or left-hand.
  - Insert ▸ **Threaded Hole** draws the holes on the part you selected and adds both toolpaths, the hole and its thread.
  - Insert ▸ **Thread Test Plate** cuts one screw size six times, each a little larger, so you can find the fit before you cut a part.
  - Enter your thread mill in the Tool Library first: how wide its tooth is, how wide its neck is, and how far down it reaches. RapidCAM refuses a thread that cutter cannot make, and says why.
  - It works in flat stock, not on a cylinder, and the 3D view does not draw threads. So far we have cut threads in wood.
- **The Toolpaths panel says when a tool in the job differs from your Tool Library.** A job keeps its own copy of each tool, so editing the library never changes a toolpath by itself. The notice shows what differs and how many toolpaths use the tool. **Update** takes the library's numbers for all of them, and Undo puts it back. **Keep** leaves the job as it is.

### Fixed

- **The desktop app looks for a new version every time it starts.** It asked at most once in 24 hours, so a release could go unmentioned for a day however often you opened the app. It also looks once a day while it stays open, and tries again an hour later if it could not connect. **Later** still means you are not told about that version again.
- **Cancel in the toolpath dialog undoes Load from Library.** Loading a tool the job already used changed every other toolpath on that tool at once, and neither Cancel nor Undo put them back. Now nothing changes until you apply, Undo works, and the dialog says how many other toolpaths will change.
- **Drilled holes show in the export picture and on the setup sheet.** Only the travel between them was drawn, so a board with drilled holes looked as if they were missing. Each hole is now a ring the size of its drill with a dot in the middle, as on the drawing. The program itself always had them.

## [3.1.0] — 2026-12-25

The desktop app can now update itself, and through holes come out full width at the underside of the board.

### Added

- **Shelves set back from the front.** Insert ▸ **Cabinet Shelf / Dado** has a new size, **Shelf setback from the front**, for shelves that have to clear a door or a hinge. The shelves are cut that much shallower and their slots start at the shelf's front edge. The top and bottom stay full depth. Cabinets you already have do not change.

- **Update from inside the app.** When there is a new version, the desktop app says so and **Update now** downloads it while you keep working, with a progress bar and a Cancel. When it is ready, RapidCAM offers to save your work, closes, and starts the installer. Nothing happens until you press the button, and it will not close while a program is being sent to your machine. **Help ▸ Check for Updates…** looks at once.
  - **From the Microsoft Store**, it now tells you when the Store has a newer version and opens the Store for you.
  - **In the browser**, a tab you left open tells you when there is a new version. It refreshes only when you click **Refresh**, and offers to save first.
  - On a Mac, the download opens and you drag RapidCAM to Applications as before. The Linux .deb still links to the download page. Updating on Mac and Linux has not been tried on real machines yet.
  - Version 3.0.0 does not have this, so 3.1.0 is the last one you download yourself.

- **Open in Desktop App.** In the browser, File ▸ **Open in Desktop App…** saves a copy of the open design; open it from the browser's downloads and it opens in RapidCAM on your computer. It works with the desktop app you already have. Your design in the browser stays as it was.

- **A file laid out for a bigger machine says so when you open it.** If the parts are spread wider than your machine can reach, a notice gives both sizes and offers to nest them onto sheets that fit, with your machine's size filled in. It needs the size of your machine in Machine Settings.

### Fixed

- **A hole drilled through the board is its full width at the underside.** A drill ends in a point, and the toolpath stopped with that point at the bottom of the board, so the hole was too narrow there for its screw. A new setting in the Drill toolpath, **Drill tip through bottom**, sends the point through. It is on for holes from the Insert menu and Suggest Toolpaths, and when you set the depth to the full board. The point goes into the board underneath: 1.65 mm for a 5.5 mm drill. Your existing files cut as they did. The check before export points out holes like this and offers to fix them in one click.

- **A message at the bottom of the screen no longer blocks clicks.** "Plugin update available" stays up for eight seconds and could lie over a menu item, which then did nothing when clicked. Clicks now reach what is under it.

- **The Help guide draws only real keys as keys.** Any words in brackets used to appear as a keyboard key, such as "outside" or "endpoints connected". They now read as ordinary text.

## [3.0.0] — 2026-12-24

For people who make parts that have to fit: joints that follow your real board, a parts list and nesting that respects the grain, holes for real hardware, and a printed sheet to set the machine up from.

### Added

- **Every joint fits the board you measured.** Type the board's real thickness in Project Settings and the boxes, box-joint panels, shelves and Finger Joint tool follow it. **Joint clearance**, beside it, is how much wider a slot is than the part that goes into it. Change either one and the parts, grooves and depths are redrawn to fit, where you put them. If a part grows into its neighbour, a notice says so and offers to nest again. In a formula, the clearance is `fit`.

- **Fit Test Coupon.** Insert ▸ **Fit Test Coupon** draws a plate of slots, each a little wider than the last, and a key from the same board. Cut it, push the key into each slot from the clipped corner, and the first one it goes into by hand is your Joint clearance. For a router. Not yet cut on a real machine.

- **Choose what you are cutting.** Set **Type** under Material in Project Settings, or **Material** in New Project, to softwood, hardwood, plastic or aluminium. Toolpaths then get the feed, plunge, spindle speed and depth per pass that Sienci Labs publishes for that material, for 1/8" and 1/4" end mills with one or two flutes and their 3 mm and 6 mm twins. Any other bit keeps its own numbers, and a message says which. It replaces what you typed, and one Undo puts it back. They are starting points for an average hobby machine. The check before export warns about a pass deeper than the published one.

- **Toolpaths use the bits in your library.** Parts from the Insert menu, Suggest Toolpaths and new toolpaths now pick a tool you have, with its own number and feeds, and never one wider than the cut. They used to make up a 6 mm end mill and call it T1. If nothing in your library fits, RapidCAM says which toolpath needs what.

- **A 3 mm and a 6 mm end mill** are now in the tool library, beside the 1/8" and 1/4". A drawing in millimetres starts on the metric ones.

- **Closed Box.** Insert ▸ **Closed Box** draws a box with finger joints on every edge, lid and bottom included. It has no grooves, so a laser can cut it as well as a router. On a laser, Insert asks for the kerf width, so the parts come out the size they are drawn. Not yet cut on a real machine.

- **Sizes the way you think of them.** The Finger-Joint Box and the Sliding-Lid Box ask whether your sizes are for the inside or the outside, and show the other. Cabinet Shelf / Dado takes the height of each shelf. Spoilboard / Fixture Grid has hole sizes for screw-in inserts and tee nuts, and T-tracks that repeat or run along an edge, with slots cut square to the ends of the board.

- **A new toolpath starts as what you selected.** Select holes and it opens as Profile (inside), or as Drill when you have a drill of that size, with a bit that fits. It also goes ahead of the cut that frees the part, so the holes are cut while the board still holds it.

- **Corner overcut for slots in the edge of a part.** It was hidden on an outside profile, where a slot that another board drops into needs it most.

- **Cut a drilled hole to size with one click.** A drill makes a hole as wide as the bit, not as wide as the circle you drew. When an end mill is too small for the hole, the warning now has a button that cuts it as Profile (inside) with the same bit and depth. It is there when you export and when you open a file.

- **An easier tool library.** Select several tools with Ctrl or Shift, drag them into the order you like, type a size as `1/8` or `3.175mm`, and give a tool its own stepdown and number of flutes. A number it can't use is refused, with the reason.

- **Hardware Holes.** Insert ▸ **Hardware Holes** draws the hole a screw, a screw-in insert or a tee nut needs, on the part you have selected: one, a row or a grid. Pick M3 to M8 and the hole is filled in; for a screw with its head sunk in, so are the recess's width and depth. The toolpaths come with it, with a bit from your library that fits, and run before the part is cut out. Not yet cut on a real machine.

- **Hinge cups, hinge plates and shelf pins.** Three more choices in Insert ▸ **Hardware Holes**, laid along the edge of the door or cabinet side you have selected. Hinges are spaced by the part's own height, and a door and its side line up when both have the same distance from hinge to hinge. Sizes are Blum's, to type over for another make. The dialog warns when a cup would come out of the door's front. Not yet cut on a real machine.

- **Cross-Lap Boards.** Insert ▸ **Cross-Lap Boards** draws boards that slot into each other at right angles: two for an X stand, more for a drawer or crate divider. Type the whole size and how many boards run each way, and the dialog says how big each space is. The slots follow the board's thickness and the project's Joint clearance, and get dog-bones on a router. Not yet cut on a real machine.

- **Bolted Joint.** Insert ▸ **Bolted Joint** draws two boards that bolt together at a right angle and come apart again: tabs on one, slots and bolt holes in the other, and a slot that holds each nut so you need only one spanner. Pick M3 to M8 and how many, and the dialog picks a bolt length and says if yours is too short. The slots follow the board's thickness and the project's Joint clearance. Not yet cut on a real machine.

- **What to set up at the machine, before you export.** The export preview now shows the board, its clamps and zero in the picture, and says in words where to set zero, which bits go in and in what order, whether the program stops for each, how deep it cuts into the board underneath, and how far the bit reaches past the stock. **Print setup sheet** puts it on one page to take to the machine. Exporting one toolpath or a selection opens the same preview.

- **Speeds, feeds and laser settings on the setup sheet.** Each bit now says its spindle speed, cutting feed and plunge feed, in the export preview and on the printed page, and toolpaths that share a bit but not a speed are listed with their own. If the program sets no spindle speed, it says so. A laser job says how thick the board is and gives each toolpath its power, speed, passes and kerf, with the power both as the percentage you typed and as the number your controller gets. A drawing without a name is no longer headed "untitled".

- **One preview for a job of several programs.** Parts nested on more than one sheet, a two-sided job and an inlay now open the export preview too, with a tab for each program and one Export for all of them, in place of a box per program that only came up when something was wrong. Each tab has its own picture, stock, zero, bits and depth, and says if the check found something. Side B says which way to turn the stock over and what to do with zero, and the plug of an inlay says when it needs a bigger board than the stock you drew. **Print setup sheets** prints a page for each.

- **Save and load your setup.** File ▸ **My Setup** puts your tool library, machine settings, laser presets, saved blocks and new project defaults in one file: a backup, and the way to move them between a browser and the desktop app. Loading shows what is in the file beside what you have, lets you pick the parts to replace, shows any start and end G-code it would add to your programs, and can be undone. Designs, plugins, your rcamhub sign-in and your sender are not in it.

- **Panels you can move and widen.** Drag the left edge of the right-hand column to make it wider. Drag **Properties**, **Variables**, **Layers**, **Project Settings** or **Toolpaths** by its title to float it over the drawing or dock it on the left, or pick a place from the button in its title. A panel out of the column stays in view on both the Design and Toolpaths tabs, and one click puts it back. A tab with nothing left in it goes away until you put a panel back, and so does the column. RapidCAM remembers where you left them.

- **Zero on new drawings.** Machine Settings now has where zero starts when you begin a new drawing, whether with New Project or by drawing on, or importing into, the blank one the app opens with. Files and examples keep their own zero. A zero you saved with **Save as default** in New Project carries over, and now also applies to that blank drawing.

- **A file that does not say where zero is opens with it at the front left, on top of the stock.** It used to take the zero of the drawing that was open before it. Files saved by RapidCAM always say.

- **You are told when a change leaves a joint out.** Go to a thicker board and the bolt of a Bolted Joint can be too short for it, which leaves two plain boards. A notice now says so at once, with the bolt length to use, and the export check reports it as an error until it is mended. Cross-Lap Boards that lose their slots and Hardware Holes that lose their recess say so too. Mend the part with **Edit…**, or go back to the thinner board, and its toolpaths cut the joint again: before, they stayed empty.

- **A Variables button.** The **ƒx** button at the left end of the constraint bar opens the Variables panel from either tab, whatever is selected, and puts the cursor in the first value.

- **A Desktop app button in the top bar** of the web version, linking to the download page. In a narrow window it makes room for the menus; the link in the Help menu is still there.

- **Headings in the Insert menu.** Its parts are listed under Boxes and Trays, Joints and Cabinets, Panels and Shapes, and Workshop.

- **Place a hole or a slot by typing how far it is from the part's edges.** Select it, and Properties lists its distance from the left, right, bottom and top. Type 37 beside **Left** and it goes there, without adding up where the part itself lies. A round hole or a slot is measured to its centre, or a slot to its sides if you tick that, and several holes picked together from the outermost one. Type a formula and the distance stays when the part or the variable changes.

- **Parts you drag leave room for the cutter.** A part that a profile cuts out now stops one cut away from its neighbour (the width of the bit, plus any finishing allowance), and still lines up with it along the other edge. Before, it snapped edge to edge, and each part's cut went into the other. Hold Ctrl while dragging to put it anywhere. Shapes that no profile cuts out, and laser jobs, snap as they always did.

- **Parts too close together are marked on the drawing.** Where a cut would go into the part beside it, the strip it would take shows in red, with how far apart the two are and how far they need to be. The export check always caught this, but only at the end. Moving, turning, pasting or picking a bigger bit all count.

- **A warning for feeds your machine can't reach.** A controller runs a feed above its limit at its own top speed, without a word, so the job takes longer than planned. With your machine's speeds filled in under Machine Settings, the check before export now names the toolpath and both numbers.

- **More than one board.** A job can now use boards of different thicknesses, such as a drawer with 12 mm sides and a 6 mm bottom. In the Finger-Joint Box and the Sliding-Lid Box, set **Bottom** to "Its own thickness": the grooves are cut to fit it, and the bottom is drawn on a 6 mm board of its own, above the stock. To add a board yourself, use **Add a board** in Project Settings. To move a part, right-click it in the parts list. Each board gets its own program, cut to its own thickness, and **Nest parts on sheets** keeps every part on its board. The cut list, the 3D preview and **Send to machine** all know which board is which. Not yet cut on a real machine.

- **What you add to a part stays with it.** Put a cable hole or a row of shelf-pin holes in a cabinet from Insert, and it moves, turns and copies with the cabinet, and **Edit…** brings it along when a part changes size or place. Before, the holes stayed where they were and were drilled into whatever lay there. If a part comes out too small for something you added, a notice says so and shows it to you. Right-click a part and choose **Select This Part** to take one panel with everything in it.

- **Cut one part again.** Right-click a part, on the drawing or in the parts list, and choose **Cut this part again…**. You get a program with only that part, zeroed on a piece of its own, and the dialog says how big a piece to put on the machine, which way its grain runs and where zero is. The drawing and its nest are left alone. Not yet cut on a real machine.

- **Grain direction.** Each part in the parts list can say which way its grain runs: along its length or along its width. Click the small board at the end of its row. The drawing shows an arrow, the cut list gets a column, and **Nest parts on sheets** lays every part along the grain of the sheet. A shelf cabinet from Insert comes with it set, up the sides and side to side on the shelves; before, nesting one with "Keep grain direction" on could lay the shelves across the grain of the sides.

- **Part names on the drawing, and on the wood.** Each named part shows its name on the canvas (View ▸ Part names hides them). **Engrave part names**, under the parts list, adds them as text on the parts, clear of every pocket and hole, with one shallow toolpath that runs before the parts are cut out. Run it again after a change and it brings the names up to date. Not yet cut on a real machine.

- **A list of your parts, and a cut list.** The Design Tree (Ctrl+B) now starts with the parts in your drawing: name, count and the size of board each one needs. Click one to select it with everything in it. Double-click to name it; copies, mirrored copies and patterns keep the name. Parts from Insert arrive named, such as Front wall or Shelf, and Edit… keeps a name you changed. **Copy cut list** puts names, counts, sizes, thickness and material on the clipboard, ready to paste into a spreadsheet.

- **Drop in a photo and trace it.** Importing a picture now asks what it is for: trace its outlines, or carve it (engrave it, on a laser). Tracing goes straight to the outlines, without placing the picture first. Type the picture's real width and a clearance, and a photo of your tools becomes a drawer insert. It also works out by itself whether the subject is darker than its background; it used to assume light on dark, which traced the frame of an ordinary photo.

- **Cut tabs off on a last lap.** A new box under **Tabs** in a Profile toolpath. The tabs hold the part through every pass, as before. Then the tool goes round once more at full depth without lifting, like a finishing pass, and cuts each tab away as it reaches it, so there is nothing to chisel off or sand. A tab taller than the stepdown is cut in slices, back and forth along the tab, none deeper than the stepdown. With a finishing pass on, the finishing lap is the one that cuts the tabs, so there is no extra lap. The part comes loose on that lap, and the dialog says so under the box: hold it down some other way first (screws, double-sided tape or a vacuum table). The 3D preview shows the outline cut clean through. Pre-flight now knows nothing holds that part afterwards, so machining inside it after the cut-out is an error rather than a warning. The two-sided flip check does the same: it warns that the part comes loose before the flip. Checked by reading the posted program back: no tab left and no cut deeper than the stepdown, for stepdowns from 0.75 to 3 mm and tabs from 1 to 4 mm tall, with and without a finishing pass, on a circle, on two parts that share a cut line, and with "Skip edges on the stock edge". Not yet cut on a real machine.

### Changed

- **Joint clearance is now the total gap.** In boxes and box-joint panels it used to be left on both faces of a finger, so 0.10 mm made a joint 0.20 mm loose. Now 0.10 is 0.10 everywhere. Boxes in files you already have keep their fingers, and the bottom gets that much more room the next time the box is redrawn. New boxes at the same number come out tighter than before, so cut a Fit Test Coupon first.

- **Parts from Insert land on the stock.** They are laid out where they can be cut, and a notice says how many don't fit. If you change the board, parts you haven't moved are laid out again.

- **The rulers and the grid count from your zero**, the same as the status bar and the program. They used to count from the corner of the sheet.

- **New spoilboards start with holes for M6 screw-in inserts**, 9.13 mm wide and with no counterbore. Holes are no longer drilled under a T-track. A spoilboard you already have keeps its sizes, but loses the holes under its tracks the next time it is redrawn.

- **The constraint bar shows only what fits.** It used to show every constraint all the time, nearly all of them greyed out. Now you see the ones that fit what you have selected, each with its name beside the icon, and hovering one says what it does. The Align buttons appear once there is something to centre.

- **Properties gives a circle's diameter, not its radius**, as drawing one already does. A formula you wrote for a radius still says Radius and works as before.

- **Circular Pattern starts at the middle of the part** the holes are in. Before, it started at the picked hole's own centre, which it then had to refuse.

### Fixed

- **Hold-down tabs stay off finger joints**, where the stub left behind would stop the joint closing. Drawings from another program and boxes in files you already have get this too.

- **Nesting a part with a pattern of holes could leave the holes in the wrong place.** When Nest turned the part, the next change laid its holes out the old way round. The pattern now turns with the part.

- **Nest keeps a spoilboard in one piece**, and at its own size. It could take the board for the old sheet and pack its holes as parts. Clamps are no longer nested.

- **New Project starts empty after a nested job.** It kept the sheets of the job before, so its program came out split over them.

- **Editing a box's thickness changes the depth of its grooves too.** A depth you typed yourself is left alone.

- **A built-in tool you delete stays deleted.** It used to come back the next time the library opened.

- **"Bigger than the sheet" is only said of parts that are.** When it is Keep grain direction that stops a part from fitting, the message now says that.

- **Reopening a recent file no longer says its settings were damaged.** A long message could name dozens of settings as "not numbers" and say they had been set to their defaults. They were only settings nobody had filled in, and the program they made was the same. When a file really is damaged, the message now names the first few settings, under the toolpath they belong to.

- **Tabs stay out of a nut's slot.** Hold-down tabs are kept off the T-shaped slot a nut sits in and off the edge that slot is in, where a stub would hold two boards apart. That goes for drawings from another program too.

- **A part added on Edit stays on the stock.** One more shelf or board from **Edit…** went wherever the generator draws it, even past the edge of a board with room elsewhere. Parts you haven't moved are now laid out again to fit, and a notice says so if they can't. Parts you moved stay where you put them.

- **Center moves the slot, not the part.** Pick a slot drawn with the Slot tool and the plate it is in, and Center now puts the slot in the middle and leaves the plate alone. Before, the plate jumped to the slot, and the slot could be squashed flat. One click on any line of the slot is enough. The same goes for polygons, ellipses and outlines drawn with lines. If the lines of an outline only touch and aren't joined, a message says so and nothing moves.

- **A line that ends on an edge comes out straight.** Drawn nearly level or upright, a line already snapped straight in open space, but not when it ended on another shape's edge: it stopped a hair off, with the "in line" guide showing all the same. Now it stays straight and its end stays on the edge. With Shift, it also stays attached to the edge it ends on, which it didn't before. An **H** or a **V** on the line shows, as you draw, that it will stay level or upright. Hold Ctrl for a line that is meant to slope a little.

- **The corner of an outline drawn with lines can be pulled again.** Where a level and an upright line met, dragging the corner did nothing. That was every rectangle or L drawn with the Line or Polyline tool. Where only one of the two was level or upright, the corner moved one way and not the other. Now the corner follows the pointer and the two lines come along, so the outline keeps its square corners. If a dimension holds the width, only the height changes.

- **A dimension that changes a shape's size says so.** A hole drawn on the very middle of a part is tied to it, so placing that hole 37 mm from the edge makes the part 74 mm wide. A message now gives the size before and after.

- **Placing a shape with a dimension no longer changes its size.** Set a slot 30 mm from a part's edge and the slot moves there; the part stays where it is and both keep their size. Before, a 40 mm slot could come out 75 mm wide in a part that had lost 35 mm, with nothing said, and a round hole could shrink the part it was placed in. The same goes for shapes joined by a constraint. If you placed anything this way in a rectangle you drew yourself, check the sizes in the drawing.

- **Dragging a part takes along what is placed in it.** A hole or a slot that is dimensioned to a part now moves with the part when you drag it, and neither changes size. Dragging the slot moves it only as far as its dimension allows.

- **Center uses the wall you are working in.** With a slot in one wall of a box, Center puts it in the middle of that wall, not of all the walls together. If a dimension already holds the slot, it now says so and leaves the slot as it is.

- **The Dimension tool picks the edge you point at.** Zoomed out, a click on a part close to the edge of the stock could measure from the stock instead.

- **No false "plunging too fast" warning.** The check before export compared each plunge with whatever was cut before it. After engraved part names, which cut slowly, an ordinary outline was reported and you were asked "Export anyway?". Each toolpath is now held against its own cutting feed, its first plunge included, and coming down to the top of the board is not counted.

- **A slot and small holes picked together start on a bit that can cut something.** When no one bit fits every shape you picked, a new toolpath now starts on the one that fits the most of them. Before, it kept the last bit even if that fitted none. The warning says how many shapes will not be cut, instead of saying the toolpath will be empty when only some of it is.

- **A profile no longer goes round twice on every pass.** The cutter took a whole lap of the part to work its way down, then went round again to cut the pass level. On a cabinet panel that was two metres of slow descent each time, whatever **Ramp angle** said. It now goes down over a short ramp (34 mm for a 6 mm pass) and goes round once. A 600 × 400 mm panel in 19 mm plywood drops from an estimated 5.0 to 3.1 minutes. The two laps used to share the work, so one lap now cuts the whole stepdown: if your feed or stepdown was only just right for the bit, cut a test piece first. Steep ramps slow down so the bit never sinks faster than the plunge rate. Not yet cut on a real machine.

- **Ramp angle works on profiles.** It is now in the toolpath dialog for a profile (among the settings behind **Show more**), and opening a profile that came with an angle, such as one from another program, no longer throws the angle away when you apply.

- **Cut this part again cuts the part as it is drawn.** For a part whose size follows the stock by a formula, such as a spoilboard set to `stock_width - 40`, the program was made for the part redrawn to the size of its own small piece.

- **Exporting some of the toolpaths of a nested job.** With parts nested on several sheets, exporting one toolpath or the ticked ones wrote a single program for the whole layout, so the parts of every sheet after the first were cut beside the sheet on the machine. You now get a program for each sheet, as Generate G-code always gave. Send to machine asks which sheet to send, where it used to refuse.

- **Parts off the sheets are no longer left out without a word.** If a shape with a toolpath lies on no sheet, the export says so and shows it to you first.

- **Nested copies made with a pattern are all cut.** A toolpath on a pattern cuts every copy. Nest breaks up a pattern whose copies are separate parts, and the toolpath then cut only the first one, and nothing said so. The same happened when you deleted the shape a pattern was made from. The copies now stay in the toolpath. If you nested a job like this before, check that its toolpaths still list every part.

- **A dimension to the edge of a cabinet side no longer bends the side.** With a hole dimensioned from the top edge, changing the height in **Edit…** pulled one top corner 50 mm down, and the profile would have been cut that way. A part from Insert now keeps its shape, and the hole moves to meet the dimension.

- **Nested parts are exactly the gap you asked for.** Parts that met corner to corner could land about a hundredth of a millimetre too close. The export check then read the same corners as a tenth too far apart, and warned about a gap nobody had changed. Both now measure the real distance. The check also no longer counts parts that only meet diagonally, where four parts sit in a square: there is no strip between them to cut twice.

- **A groove along the end of a panel stays with the panel.** After Nest turned a panel, a groove touching its end could be taken for a part of its own, and nesting again could move it somewhere else.

- **A plate with carved letters is one part.** With two or more letters or pockets cut in it and no cut-out toolpath yet, Nest took the plate for the old sheet and the letters for the parts.

- **Double-click to rename works in Chrome and Edge.** In the Design Tree the name box closed as soon as it opened, for shapes and groups alike.

- **Rotating a rectangle keeps its layer.** Turned to anything but a quarter-turn, a rectangle moved to the default layer and lost its name, its lock and a clamp's height.

- **A plate as big as the stock is a part.** Nest took it for the old sheet and tried to pack its holes. A plate that is cut out itself, or that has only round holes in it, is now nested whole.

- **A slot keeps its shape when you give it a size.** Dimensioning a slot's side from 50 mm to 40 used to bend it: one side came out 40, the other 48, and the round ends bulged. Slots now stay slots at any length, width or angle. Slots in your saved files get this when you open them, unless they are already bent.

- **Dimensioning a sloped line no longer turns it.** A 50 mm line at 29 degrees dimensioned to 40 mm came out at 19 degrees, and a big change could fail altogether. Sizes and constraints now move a drawing as little as they can, whichever way it lies. Making two lines parallel, for example, no longer changes their lengths by a third.

- **A size typed in Properties is the size you get.** Length, Angle, W, H, Sweep and Radius on a shape joined to others came out part-way between the old size and the one you typed. If the drawing can't take the size, RapidCAM says so and changes nothing.

- **Changing an angle no longer stretches the shape.** An angle dimension taken from 0 to 90 degrees left a 50 mm line 107 mm long, and a slot turned to 200 degrees closed up. Lines and slots now turn at the size they are, whether you change the angle on the drawing, in Properties or through a formula. Whatever hangs off the end of a turned line comes along unchanged. Of two lines with an angle between them, the second one you picked turns, unless something holds it.

- **A machine setting you cleared no longer comes back.** Settings first saved before September 2026, such as start and end G-code or the machine's travel, returned after a reload when you had emptied them. One of them may come back a last time with this update: clear it again and it stays cleared.

- **Reverse keeps a line joined to its neighbours.** Reversing one line of a joined outline swapped its ends without telling the lines attached to it, which could fold the outline up.

- **Dimensioning an imported part could cut inside it.** A DXF outline arrives as separate lines. Changing one slot's width moved only that line and left gaps too small to see, and Profile (outside) then followed an open line, inside the part. Imported DXF and SVG corners that meet are now joined, so the neighbouring lines move too.

- **An outline that looks closed but has a gap in it is named before you cut.** Pre-flight and the toolpath dialog say how big the gap is and how to close it.

- **Nesting a second time could stack parts on top of each other.** Parts left off the sheets, because Keep grain direction forbids turning them, stayed underneath the nested ones. They now move clear of the sheets, so nesting again finds every part.

- **Better starting toolpaths.** A closed outline drawn as separate lines starts as Profile (outside) instead of on the line, and a hole inside its counterbore circle starts as a hole.

- **C, P, E and H work again with shapes selected.** If the selected shapes can't take the constraint, the key switches to its tool. V and K say what they need.

- **Reverse no longer changes an arc's shape.** Reversing a quarter circle turned it into the other three quarters. Arcs always run counter-clockwise, so Reverse now leaves them as they are and says so, and still reverses everything else you selected.

- **A number typed into an Angle to X dimension is degrees.** In an inch drawing, 30 was stored as 762 and the line pointed at 42 degrees. It now means 30 in any drawing, on the canvas and in Properties, and the box opens showing degrees. Zero and negative angles work there too, and a formula can take a line to zero or below. `lean = 30` makes a variable worth 30 degrees.

- **3.05 stays 3.05.** A zero right after the decimal point was dropped, so a size of 3.05 became 3.5 and 25.05 became 25.5, in dimensions on the drawing and in the Variables panel. Opening a 25.05 dimension and clicking away was enough to change it. If you have used sizes like these, check them.

- **Units inside a formula.** `200 - 3mm` and `w - 1/4in` now work. When an Insert dialog can't read a value, it says which one.

- **A tab at the very start of a profile lap was drilled through.** When the point where a lap starts and ends fell inside a tab, every pass below the tab's top plunged to full depth there (or dropped to it at the end of the lap), leaving a cutter-sized hole through that tab. It takes a lap that starts inside a tab, which wide, overlapping tabs do. None of the bundled examples hit it: their programs are unchanged. A lap that starts or ends on a tab now goes in and comes out at the tab's top.

- **Send to machine: a reply that comes too late no longer answers the wrong command.** RapidCAM pairs each `ok` from the controller with a command by order, because GRBL replies carry no label. When a command went unanswered and was given up on, its `ok` could still arrive later and be taken as the answer to whatever was sent next: an unlock or a jog reported done before it had run. Now, once a command times out, RapidCAM sends no further lines and says to press **STOP** (or reconnect). STOP, hold and status requests still go out. After STOP, RapidCAM waits for the controller's start-up line (`Grbl …`) before it sends anything, so a reply from before the reset can't be mistaken for a new one. STOP also sends one reset instead of two. A command can still wait as long as it needs while the controller reports it is busy, as before. Checked on a grblHAL simulator with a reply held back past the timeout. Not yet tried on a real controller.

## [2.15.0] — 2026-12-19

### Added

- **Plugin commands: tools that work on the shapes you select.** A plugin can now add a command. Select some shapes, then run it from the **Plugins** menu or from **right-click → Plugins**. A command with settings asks for them first and remembers them. The first plugin is **Shape tools**, on the plugin list's **Browse** tab. **Simplify polylines** removes the points within a tolerance of the line, for DXF imports with thousands of points per curve, and **Bolt circle** draws holes evenly round a selected circle's centre.
  - **A command sees only what you selected.** It gets a copy of the selected shapes it works on (lines, arcs, circles, ellipses, rectangles, polylines, curves, points and text) and nothing else of your design: no other shapes, layers, variables, toolpaths, file name or rcamhub data, and never an image. It still has no network, no files and no storage. Each run uses a fresh sandbox, closed when the run ends. The Plugins dialog's description of the sandbox now says this, and installing a plugin with commands says it too. The first time each command runs, RapidCAM asks once whether it may read your selection, and asks again after the plugin updates.
  - **One undo step, all or nothing.** RapidCAM checks every change a command returns before applying any of it. If the command fails, takes longer than 4 seconds, touches a shape it was not given, or the design changes while it runs, nothing changes, and you are told why.
  - **It never changes what you did not select.** Constraints, dimensions and formulas on a shape a command changes are removed, because solving them again could move other shapes, and the message after the run says how many. Undo brings them back. Locked shapes, and shapes that belong to a part, a linked block, a pattern or a finger joint, can be read but not changed. Toolpaths keep cutting an edited shape, and cut the shapes that replaced one.
  - `plugin-check` and the MCP `check_plugin` tool run each command on RapidCAM's test selection, and with `--rcam` (`rcam`) on a whole design. The guide's new "Selection commands" section covers the file. This is plugin API 4.

- **Tool library import plugins: bring your bits in from other CAM apps.** A plugin can now add a tool library importer. The Tool Library's **Import…** (and dropping a file on it) then reads that format too, and the plugin's entry in the **Plugins** menu opens the same file picker. The first is **Vectric tool database**, on the plugin list's **Browse** tab. It reads the `.vtdb` files VCarve, Aspire and Cut2D keep their tools in, and the Vectric downloads bit makers publish: end mills, ball noses, V-bits and tapered ball noses, with their feeds, speeds and tool numbers.
  - **You see the tools before anything is added**, in the same preview as the Fusion 360 import: search, filter by type, tick what you want. A tool already in your library (same type, name and diameter) is marked "already in your library" and starts unticked.
  - **RapidCAM checks every tool the plugin reads.** Each must have a known type, a unit (mm or inch, which RapidCAM converts) and a diameter, angle, feed and speed in a sensible range. A tool that fails is listed in the preview with its row and the reason, and the rest still import. The plugin gets a copy of the file you picked and nothing else: no network, no other files, and no view of your library.
  - An import never replaces a tool. Every imported tool is new, and one whose T-number your library already uses gets the next free number.
  - Vectric files keep feeds per material. The importer takes one material's feeds for each tool, and the preview says which.
  - `plugin-check --tools <file>` and the MCP `check_plugin` tool (`toolsFileBase64`) have an importer read a file and report what the preview would offer. The guide's new "Tool library importers" section covers the file. This is plugin API 3.

### Fixed

- **A tool library file that could not be read now says so.** The Tool Library's Import used to fail silently on a broken or unreadable Fusion 360 file. It now names the file and the reason.
- **Importing a Fusion 360 library no longer makes two tools share a T-number.** With "Auto-assign" off, a file number already in use now gets the next free number.
- After installing a plugin, the message no longer says its parts are in the Insert menu when it adds none. It now points to the Plugins menu, which lists everything a plugin adds.

## [2.14.0] — 2026-12-19

### Added

- **A Plugins menu.** Plugins now have their own menu in the top bar, next to Insert. It lists every installed plugin with what it adds: its parts, which open as from the Insert menu, and its controllers, which open **Machine Settings**. At the foot are **Manage plugins…** (update or remove), **Browse plugins…** (the plugin list) and **Install from file…**, which goes straight to the file picker. **Insert → Plugins…** still works. On windows narrower than about 1320 px the top bar's spacing tightens, so its labels stay on one line down to about 1140 px wide, narrower than before.

- **Post-processor plugins: add your machine's controller.** A plugin can now add a controller to **Machine Settings**, next to GRBL, LinuxCNC and Smoothieware, and every mill program is then written for it. It is listed as "*name* (plugin)". The first one is **Mach3 / UCCNC**, on the plugin list's **Browse** tab: parenthesis comments, `T M6` tool changes and `.tap` files.
  - **A post plugin does not write your toolpaths.** RapidCAM writes the GRBL program as always (the preview shows that one), and the plugin only changes how its lines are spelled: numbers, comments, line numbers, and its own lines for the tool change, spindle, coolant and program end. A plugin may also bring code for a line, which runs in the same sandbox as part plugins.
  - **Every program it writes is checked against the GRBL program, move by move**, before you can save or send it: the same moves in the same order, the same coordinates and arc centres, the same feed, spindle, coolant and tool at every move, a spindle stop and a program end, plain ASCII, and no word a post may not add. A difference is a pre-flight error naming the first line that differs; like any pre-flight error you can still export past it. A plugin whose post fails on RapidCAM's own test jobs is not installed.
  - Rotary jobs and stitch tiling still need a built-in controller, and say so. Laser and tufting machines don't use post plugins.
  - `plugin-check` and the MCP `check_plugin` tool run a plugin's posts too, and with `--rcam` (`rcam`) check a design's programs as an export would. The guide's new "Post-processors" section covers the file.

## [2.13.0] — 2026-12-19

### Added

- **Pick your machine in Machine Settings.** A new "Your machine" list holds 47 routers, from a 3018 to a 5×12 ShopBot, grouped by size. Picking one fills in its bed travel X and Y in your units; the numbers stay editable, and Save stores them as before. The travel is what pre-flight checks a job against and what spoilboard surfacing covers, so a new mill user no longer has to look it up. Not listed? Leave it on "Not listed" and type the travel in.
- **Plugins: a list to browse, ZIP packages, and updates.**
  - **Browse** in **Insert → Plugins…** lists plugins to install with one click, as **Official** and **Community**. It starts with two official ones: a **Cabinet door** with 35 mm hinge cups, pilot holes and its toolpaths, and the example flange. Each plugin on the list is pinned to one file by its SHA-256 hash, and the app refuses a download that doesn't match, so what was reviewed is what runs. To get a plugin listed, open a pull request; the guide says how.
  - **ZIP packages.** **Install from file…** also takes a `.zip` holding `plugin.js` and an optional README, which the dialog shows under **Read me**.
  - **Updates.** A plugin that names its GitHub `repository` is offered that repo's newer releases. A plugin on the list is offered the list's newer version instead. The app checks at most once a day and says when an update is waiting; **Check for updates** checks at once. Nothing is installed until you click **Update**, and an update goes through the same check as a new plugin. A file that isn't the plugin and version it was offered as is refused.
  - The desktop app reads the list from rapidcam.app, so it doesn't wait for a new app release.

### Fixed

- **Send to machine no longer says "Job completed!" while the machine is still cutting.** The controller confirms each line when it queues it, not when it cuts it, so the last confirmation comes with up to a planner's worth of moves still to run, which can take minutes on a real job. The job now ends when the machine reports it has stopped. A pause during those last moves keeps it waiting; an alarm ends it as an error, not a completion. Checked against a grblHAL simulator; not yet on a real machine.
- **A relief's time on its toolpath card is now the real program's, not a rough guess.** The card used to divide the raster's length by the feed without looking at the image, which put the bundled medallion's finish at 42 minutes when its program runs 84. A relief small enough to time on every edit is now posted and timed like any other toolpath, using the speeds in Machine Settings. A very large one keeps the quick figure, and its tooltip says why. (#400)
- **Importing a Fusion tool library from a `.tools` file that was zipped by macOS or another streaming zip tool** imported no tools: those zips record each file's size after its data, and the importer read the empty size before it. It now reads the archive's own file index. An archive whose library isn't named `tools.json` also failed, with a parse error; its `.json` file is now read.
- **A share link is refused when it would unpack to more than 50 MB.** A small, deliberately crafted link could otherwise expand to gigabytes and crash the tab. Real designs are far smaller.
- **Pre-flight is about four times faster on big nests.** A sheet of 40 parts with 160 holes took seconds to check before Generate G-code; most of that was comparing every part with every other shape on the sheet, including ones far away. Shapes whose boxes can't meet are now skipped, and an inward offset that can't leave anything is answered without computing it. The findings and the G-code are unchanged.
- **A design file with a setting that isn't a number no longer turns into broken G-code.** A depth, feed rate or tool diameter stored as text, `null` or `{}` (a hand-edited or damaged file) opened without a word and came out as `G1 ZNaN` or `FNaN`, which stops a machine part-way through the cut. Such settings are now reset to their defaults when the file opens, and a message names each one so you can check it. Pre-flight also refuses any program line with a value that isn't a number, wherever it came from.

## [2.12.0] — 2026-12-18

### Added

- **Plugins: add your own parts to the Insert menu.** A plugin is one JavaScript file that adds parametric parts, like the built-in Finger-Joint Box and Spur Gear: you set them up with a few numbers, they can create their toolpaths, and they stay editable through **Edit…**. Install one from **Insert → Plugins… → Install from file…**; its parts appear in the Insert menu, and it is kept for your next visit. Each file is checked before it is installed: it is loaded and every part is built once, and one that fails is refused with the reason.
  - **Plugins run in a sandbox.** A plugin gets only the numbers you type and the size of your blank. It has no network, no files, no storage and no access to your designs or the rest of the app, and one that runs longer than 4 seconds is stopped. A test plugin that tries each way out is run in Chrome and Firefox on every build.
  - **Designs don't depend on a plugin to open.** A part made with a plugin is saved as ordinary shapes and toolpaths, so the design opens, cuts and exports anywhere. Only changing that part's settings needs the plugin installed, and the part says which plugin that is.
  - **Plugins are never installed from a design or a link**, only from a file you pick.
  - Guide for writing one: [docs/plugins.md](docs/plugins.md), with a worked example, a bolt-circle flange. The command-line tool's `plugin-check` and the MCP server's `check_plugin` check a plugin and the design it makes without opening the app. Plugins work in the desktop app as on the website, and stay installed between launches.

## [2.11.0] — 2026-12-17

### Added

- **Facing: flatten a drawn area.** Facing has a new target, **A drawn area — flatten a high spot**. Draw a shape around a proud section, choose it under *Skim*, and click inside it. Zero Z on the work around it and enter how far the area stands above zero; the passes step down to the *Finish level* (0 = level with zero). By default the cutter runs a radius past the line so no lip is left; **Stay inside the line** keeps the cutter's edge inside, like a pocket. Holes in the shape are left alone. Pre-flight stops the job when safe Z is at or below the high spot or there is nothing to cut, and warns when it finishes below zero while overhanging. Saved in the `.rcam` file (`faceTarget: "region"`, `faceTop`, `faceStayInside`).
- **Icons beside the words that needed them.** The Edit and right-click menus have an icon column: Union, Subtract and Intersect are drawn as the overlapping-shape diagrams CAD and vector apps use, and patterns, Join, Explode, Reverse, Delete, Center and the clipboard rows have icons too. The welcome screen's process chips and the Machine type select show a router bit, a laser beam or tufting loops. The status bar's grid and object snap toggles have icons and are a filled chip when on; screen readers announce them as switches. A toolpath card's type chip has a tooltip with the full name (VCV → "V-Carve (text/shape)").
- **Hover text on the File, View and Help menu items** says what each one does.

### Changed

- **Project Settings: one Material group.** The separate Sheet and Stock rectangles are now one **Material** group (width, height, thickness). Fills sheet, Offset X/Y and the sheet size sit in a **Position on sheet** fold that is closed by default and opens by itself only when the blank isn't where New Project puts it. A warning appears when the blank runs past the sheet edge. Rotary jobs show Length and Diameter there; tufting calls it Frame.
- **Shortcut captions follow your platform.** The Edit and right-click menus printed `^C` everywhere; they now read `Ctrl+Shift+J` on Windows and Linux and `⌘⇧J` on a Mac, like the File menu beside them.

- **Your first export asks which controller runs your machine, and the controller is named wherever it matters.** It used to be a silent default, LinuxCNC, shown only in Machine Settings, so a GRBL router could be sent a program that stops at its first curve (LinuxCNC writes curve engravings as `G5` splines, which GRBL refuses with `error:20`). Now:
  - **The default is GRBL** (GRBL, grblHAL and FluidNC), whose output every supported mill controller runs. The command-line tool and the desktop app's `post_gcode` use it too when nothing is set. If you chose a controller in Machine Settings before, yours is kept.
  - **The first export or send asks once**, right after the safety notice: pick the controller (GRBL is preselected, with the machines it covers named beside it) and, for a mill, whether it changes cutters by itself. Cancel stops that export. A laser is asked for its own controller; a tufting gun has none to ask about.
  - **The Machine button in the top bar names it**: "Machine · GRBL".
  - **The export preview has a Controller line.** Pick another and the program is written again for it, and the new choice is saved.
  - **Sending a LinuxCNC program to gSender, ncSender or over USB asks first**, offering **Switch to GRBL and send**, since those drive GRBL-family controllers and LinuxCNC runs programs from its own screen.
  - Help → Post-Processors & G-Code now lists only the controllers RapidCAM actually writes for. It had described Mach3/4, Carbide Motion and LightBurn posts that do not exist.

- **The Insert dialogs can be moved, and stay where you put them.** Drag a generator's dialog (Insert → any generator, or editing one you placed) by its title bar to uncover the part of the drawing you want to watch while its preview updates. The next one opens in the same spot, for every generator and after a reload; if the window has shrunk since, it is pulled back on screen.
- **No analytics banner; analytics is on by default.** Usage analytics and crash reports now start without asking, instead of a banner on the first visit. Turn them off at any time under **Help → Privacy & Analytics**; anyone who already said no keeps them off, and Do Not Track still means nothing is sent. Session replay, which records your drawing, is unchanged: off unless you turn it on there. The privacy policy is updated to match.
- **The safety notice no longer blocks the app when you open it.** It used to cover everything on the first visit, before the welcome screen and before a shared design could be seen. Now it appears the first time a program would leave RapidCAM: Generate G-code, an export of selected or single toolpaths, Send to machine, Export as tiles, or the desktop app's `post_gcode`. Cancel (or Escape) stops that export and leaves you with your design; agreeing is asked once, as before. The notice's text is unchanged, so anyone who has already agreed is not asked again. It is still under Help → Safety & Disclaimer.

### Fixed

- **The cabinet shelf generator's parts did not fit at its default settings.** The top and bottom panels were not notched for the blind stop of the rabbets, so they ran into solid side wall at the front. They are now notched whenever the slot is blind.
- **The sliding-lid box could not be assembled.** Its corner fingers were inverted, the lid did not reach its side tracks, the tracks were closed at the front so the lid could not slide out, and the inside came out a board thickness off the sizes typed. It is rebuilt on the finger box's corners. The thumb-pull choices are renamed to what they make: **Finger hole** and **Finger recess**. Every generator whose parts go together is now checked in 3-D for overlaps, missing fingers and panels that don't reach their grooves.

## [2.10.0] — 2026-12-15

### Added

- **Skip edges on the stock edge.** When the board is already cut to the part's width and the part sits flush with its edge, an outside profile ran that whole side with the bit entirely in the air beside the board. A new checkbox on outside profiles, **Skip edges on the stock edge**, leaves those sides out: the cuts running up to them stop where the bit clears the board, and each one starts with the bit plunging in the air beside it. A part that really hangs off the board is still cut there and still flagged by pre-flight, and a tab that would have landed on a skipped side is dropped with it. It is off by default, because the pass it skips is the one that trims that edge true: with it on, your X/Y zero must be exact. Pre-flight warns if the option is on but no side lies on the stock edge. Saved in the `.rcam` file (`skipStockEdges`).
- **Finger joints between panels.** Draw the panels of a box at their finished sizes, pick the **Finger Joint** tool, click the edge that gets the fingers, then the edge of the other panel it joins, which gets the slots. The joint stays live: move or resize the panels and the fingers follow; if the two edges stop being the same length, the joint draws plain edges and pre-flight says why. The form sets finger, gap and border widths, the allowance (clearance), the depth (the material thickness unless you untick it) and dog-bone or T-bone corner relief, and opens on the settings you used last. Drag a joint's handles to change its widths, and click the arrow on either side to flip which side of the line it keeps. Right-click for Swap Sides, Reverse Direction, Select All, Copy Settings to All Selected, Bake (turn the joints into plain polylines) and Remove. Copying both panels copies their joint. Pre-flight warns when the relief or the notches are smaller than the cutter, and when two joints crowd one corner. Joints are saved in the `.rcam` file (`fingerJoints`).
- **Two-finger touchpad scrolling pans; pinch zooms.** On a laptop touchpad, a two-finger swipe on the design canvas or in the 3-D preview zoomed instead of moving the view, and a sideways swipe did nothing. A swipe now pans and a pinch zooms; a mouse wheel still zooms at the cursor as before, and Shift + wheel pans sideways. Firefox mouse wheels now zoom at the same rate as Chrome's instead of barely moving.
- **Stitch: index with the end mill.** A new registration choice in **Export as tiles** mills each dowel hole to the pin's diameter with the job's own end mill, so no drill change is needed. A new **Gutter** adds spare stock around the blank for the holes to go in, so a part that fills its blank still gets them.
- **Nest Parts on Sheets… is in the Edit menu,** as well as at the bottom of the Toolpaths panel. It is greyed out, with the reason, on rotary and tufting jobs.
- **Example: a finger-jointed kitchen drawer.** A drawer box for a 24 in base cabinet and a 6 in front (21½ × 21 × 5 in), five panels on a half sheet of ½ in ply, joined by eight live finger joints. Change the width, depth or height in Variables and every joint re-cuts and the panels move clear of each other.

### Fixed

- **Pre-flight called a part flush with the stock edge "outside the stock".** With the origin on the stock corner and a part at X0, an outside profile runs the bit's centre a radius past the board's edge, with its cutting edge exactly on it, and a lead-in starts further out in the air. Pre-flight compared the bit's centre with the board and raised "moves travel outside the stock" as an error on a correct program. It now allows each toolpath its bit's radius plus its lead-in; a part that really hangs off the board is still an error.
- **Parts nested one cutter apart lost their tabs.** Two parts that share a cut line each placed tabs by their own outline, so the neighbour's full-depth pass cut them away. Each part now also rides over the tabs its neighbours left on the shared line. Pre-flight warns when parts sit between one and two cuts apart, and says the gap that would share the line. Tight nests no longer raise a false collision error.
- **Tiled parts were joined by wedges of uncut stock.** In **Export as tiles**, every tab lift was turned into a slow climb to tab height and a diagonal drop through the tab. Tab lifts in tiled programs are vertical again.
- **A saved Stitch choice of pins came back as holes** when the dialog reopened.
- **Tabs on a finger-jointed panel landed on the joints.** Tabs were spaced evenly round each part, so on a jointed panel they fell on joint faces you then had to sand flat, and a tab that crossed the inside corner of a finger was cut into two scraps that held nothing. Tabs now keep off jointed edges: they go along the edges with no joint (a drawer wall's open top). A panel jointed on every edge gets its tabs on the outer faces of the fingers, never in a slot, and no tab crosses a corner. The 3-D preview shows them where the program cuts them. Parts without joints keep their tabs exactly where they were.
- **Pre-flight warned that a ¼ in bit could not reach parts of a ½ in finger joint.** With ½ in stock and a ¼ in bit, the check reported "feature regions narrower than the tool" that were really slivers 0.01 mm wide, left over from its own arithmetic. They are now ignored; a real narrow slot still warns.
- **The Finger Joint panel ran off the bottom of a laptop screen,** so Done and the joint buttons could only be reached by dragging it up. It now fits between its top edge and the bottom of the window, wherever you drag it, and its buttons stay in view while the settings scroll.

## [2.9.0] — 2026-12-07

### Added

- **Cut beside a line, not just on it.** Profile (outside) and (inside) now work on open lines, arcs and curves too, instead of skipping them. On an open line, outside runs the tool along the line's left side and inside along its right side, looking the way the line was drawn, offset by the tool's radius so one edge of the cut lands exactly on your line. Profile (on the line) still centres the tool on it. In the toolpath list they read **Profile (outside / left)** and **Profile (inside / right)**. Leave the cut direction unset and each pass goes back and forth; set it to climb or conventional and every pass runs the same way.
- **Send only the toolpaths you have checked to the machine.** Tick toolpaths in the list and a **Send N selected to machine** button appears beside **Export N selected to one file**. It sends just those toolpaths, in list order, through the same gSender, ncSender, GEditor or USB choice as **Send to machine**. Use it to re-run one pass, or to cut only the toolpaths for the bit that is in the spindle now, without exporting a file first. Two-sided, inlay and rotary jobs are sent the way the whole job would be, but with only the toolpaths you checked.
- **Nest parts onto smaller sheets.** **Toolpaths ▸ Nest parts on sheets…** packs a job's parts onto a sheet size you choose, so a job laid out for a 4 × 8 ft sheet can be cut on a machine that cannot take one. Parts are packed by their true outline, as many sheets as it takes, at least a kerf apart: the gap defaults to the widest profile cut and every layout is checked before anything moves. Generate G-code writes one program per sheet into a zip, each zeroed on its own sheet's corner and checked against its own blank. Parts too big for the sheet stay where they were. Two-sided and inlay jobs can't be split per sheet, and Send to machine refuses a multi-sheet job: export it instead.
- **Pocket a slot exactly as wide as the bit.** A ¼ in dado pocketed with a ¼ in bit used to be skipped as too small. A pocket within 0.01 mm of the bit's width is now cut in one pass down its centre line at each depth, whatever clearing strategy is chosen, and the 3-D preview shows it. A bit any wider is still refused, because it would cut the slot oversize.

### Fixed

- **Firefox showed no cuts in the 3-D preview of a big sheet.** On a full 4 × 8 ft sheet the 3-D view built a surface of about 71 million triangle corners, and Firefox refuses to draw more than 30 million at once, so it drew the bare board and none of the toolpaths. Chrome and Edge were not affected. The surface is now built from at most four million points on any sheet; the colours and the cuts still come from the full-detail preview, so even a narrow groove shows.
- **A narrow cut could vanish in the 3-D preview of a big sheet.** Zoomed out on a full sheet, one screen pixel covers several cells of the preview, and the surface was coloured from just one of them, so a groove the width of a ¼ in cutter on an 8 ft board came and went along its length and was easy to miss among the wood grain. A pixel now shows a cut if any of the material it covers was cut, so the groove reads as a continuous line at any zoom.
- **Stitch could drill its registration marks into the part.** **Export as tiles** put its dowel holes and crosshairs wherever a seam crossed, which could be the face of a panel, a pocket floor or the groove of an outline. Marks now go only in waste: outside every outline in the drawing, clear of every toolpath, and on the stock. A mark whose spot is blocked moves along its seam to the nearest clear spot. A new **Waste margin for marks** field lets the tiles reach into spare stock beyond the cuts. A seam with no room for a mark is listed in the dialog before you export, and a margin is suggested only when it would really give that seam a mark. What the canvas previews is exactly what the tile files cut.
- **The Stitch dialog hid the tiles it was previewing.** It opened in the middle of the screen over a dark backdrop. It now sits at the side without dimming the canvas, and you can drag it by its title.
- **ncSender jobs stopped with `error:11` on a long note.** grblHAL controllers count comment lines toward their 80-character line limit, and a program's `; Notes:` header could run to hundreds of characters. Every program that leaves the app (exported, sent, or tiled) now has its lines split to 80 characters or fewer. Only comments are split; motion is unchanged.

### Security

- **Dependency updates.** The desktop app moves to Electron 45.5.0; the macOS minimum stays macOS 13, and the macOS 12 build stays on Electron 43.8.7. A critical command-injection advisory in `cross-spawn` (Windows) is fixed.

## [2.8.0] — 2026-11-29

### Added

- **Profile: On the line.** Draw a line, give it a toolpath, and the mill runs along it to the depth you set, with the tool centred on the line, so the cut is as wide as the tool. **Profile (on the line)** sits next to Profile (outside) and (inside) in the toolpath list. Unlike those two, it follows open lines as well as closed shapes: lines, arcs, curves, Pen curves and polylines, with pieces that meet end to end cut as one line. An open line is cut back and forth down the stepdown passes, without lifting between them. A closed shape takes tabs and ramps in like any other profile. Select only open lines and press **Add Toolpath**, and the dialog opens on this type. Leads, the finish pass, cut direction and corner reliefs do not apply to it and are hidden. Tabs can hold a closed shape only; an open line with tabs on is cut without them, and the program says so.
- **Tufting machines.** A third machine type, next to mill and laser, for a CNC tufting gun on a gantry. **Tuft line** stitches one row along each line. **Tuft fill** tufts each shape's outline and then fills it with rows, leaving holes empty. The planner follows the machine's rules: on a machine whose Y only climbs while stitching, each line is stitched from its low end. The gun turns to a fixed set of angles, or freely. Programs are mirrored by default, because rugs are tufted from the back. Machine Settings has a **Tufting gun** section: gun on and off commands and the waits after each, **Turn in place with the needle in**, **Stop the gun to turn**, the turn speed, **A0 points** left or right, and **Yarn change** as an `M0` pause or a `T… M6` tool change. Fill rows are joined end to end along the edge where the gun can turn in place, and a stop gun's curves are posted as arcs. The pre-flight check reads the program back against the same rules. Example: **Tufted door mat**. It has been checked in simulation and by two users on their own machines, not on a tufting machine of ours.
- **Image to Tufting.** **CAM ▸ Image to Tufting** (tufting machines only) turns a picture into a rug: choose the rug width and how many colours to find (2–8), and each colour becomes a yarn with its own layer, outlines and Tuft fill. Rename a yarn, set its colour to the real yarn, give two colours the same yarn, or leave a colour as bare cloth. On an empty tufting drawing, **Add Toolpath** offers **Start from a picture…** as well.
- **Drag knife (mill).** A toolpath for cutting vinyl, card, leather or gasket sheet with a swivel drag knife held in the spindle, which stays off. The holder is offset by the blade offset so the trailing tip follows your lines, and it swivels at corners sharper than the tolerance angle so they come out sharp. Set the blade offset, the swivel angle and the swivel depth on the toolpath.
- **Experimental: check that a mill program cuts what the drawing says.** Off by default, under **Machine Settings ▸ Experimental**. When on, every mill export simulates the program and compares the cut with the drawing. It reports material the drawing keeps that would be cut, material it removes that would be left, a wrong tab count, depth or cutter, and a profile that stops short of the bottom of the stock. A **what-if** re-checks the design at 20% thicker and thinner stock. Laser, rotary and inlay jobs are not checked, and V-bit, ball-nose, relief and facing toolpaths are skipped. The Help topic on toolpaths lists its limits.
- **Smoothieware for milling.** Machine Settings offers **Smoothieware** as a mill post-processor (it was already a laser controller). Smoothieware answers `ok` to an `M0` without pausing and has no `M6`, so on it a tool change parks and pauses with `M600`. Type `resume`, or send `M601`, to carry on. This happens even with **Automatic tool changer** ticked. Programs end with `M2`, because Smoothieware reads `M30` as "delete a file from the SD card" unless `grbl_mode` is on. That includes Smoothieware laser programs. A speed change is written `M3 S…`. The G-code glossary no longer offers `G28` to Smoothieware as "home": on its CNC build `G28` is a park move.
- **Put a drawing on the stock in one step.** Right-click a selection and choose **Center on Stock** to move it onto the blank, or **Fit to Stock** to scale it to fill the blank with a margin. The Properties panel's Transform section has **Align to Stock**, with buttons for each stock edge and centre line. An imported DXF that lands entirely off the blank now says so. These replace **Fit to canvas**, which measured from the sheet around the stock, so its Center put a drawing off-centre on the material and its Fit could scale past the stock's edge.
- **Create a variable from a dimension.** Type `name=value` into a length dimension, on the canvas or in the properties panel: `length=100` creates the variable `length` and binds the dimension to it, and one undo removes both. A plain number is in the document's unit. A name already in use is refused, so other dimensions never change by surprise. Angle dimensions cannot hold a variable.
- **RapidCAM is now available in Japanese (日本語).** The whole interface is translated and the language menu offers 日本語. A system or browser set to Japanese (`ja`, `ja-JP`) starts the app in Japanese. The Microsoft Store package includes Japanese.

### Changed

- **Menus and toolbar.** In the File menu, **Examples**, **Import** and **Export** open as submenus beside it. **AI Assistant** is a button in the top bar, next to Machine. A tool group in the palette opens its flyout when the pointer rests on its button.

### Fixed

- **Engrave cut nothing on a Pen curve or an ellipse.** Both could be picked for an Engrave toolpath, and both posted no moves and no warning, with an untouched 3-D preview to match. They are now engraved along the curve.
- **A `.rcam` file that would not open did nothing.** Choosing a broken file in File ▸ Open now says it could not be read, as the other way of opening does; cancelling is still silent.
- **rcamhub signed you out when it was briefly unavailable.** A busy (429) or failing (5xx) reply while refreshing sign-in no longer signs you out; only a refusal does.

### Security

- **The desktop app now blocks a set of compromised security certificates.** Some eMudhra intermediate certificates were compromised, and someone holding one could impersonate a website to the app on a network they can intercept. The desktop app moves to Electron 44.9.3, and the macOS 12 build to Electron 43.8.7, which refuse them. The website is not affected: browsers ship their own block.
- **Tighter defaults in the website and the desktop app.** The web build no longer ships source maps, the desktop app grants only the browser permissions it uses, and both report (without yet enforcing) a Content Security Policy.

## [2.7.1] — 2026-10-18

### Added

- **Suggest Toolpaths (mill).** The CAM panel's new **Suggest Toolpaths** button proposes operations for drawn shapes that no toolpath cuts yet: an outside cut for each outline, a drilled hole for a round hole up to 12 mm, an inside cut for any other hole, and a V-carve for lettering. The lettering is cut with a 60° V-bit to 1 mm deep, so the letters come out filled. Nothing is added until you tick what to keep and press **Add selected**. Shapes it cannot place are listed with the reason. The button is hidden on laser documents, which take their jobs from their layers.

## [2.7.0] — 2026-10-18

### Added

- **A safety notice and disclaimer.** On first launch RapidCAM asks you to read and agree to a short notice before anything else: check every program on your own machine before it runs, machine and laser safety, no warranty, and the limit of liability. It is also under **Help → Safety & Disclaimer**, and it comes back on the next launch if its wording changes.
- **RapidCAM is now available in German (Deutsch).** The whole interface is translated and the language menu offers Deutsch. A system or browser set to German (`de`, `de-DE`, `de-AT`, `de-CH`) starts the app in German. The Microsoft Store package declares `de-DE`, so the next Store submission needs a German listing.

### Fixed

- **Restore Unsaved Draft could restore a blank document.** Opening a document dropped the saved draft, and the delete ran in the background. Under load it could land after the next autosave, which left the welcome screen offering a draft whose contents were gone. The next save now waits for that delete.
- **The Add Toolpath dialog no longer covers the tool palette.** Its left-hand position started 12 px from the window edge, over every tool. It now opens clear of the palette, and a saved position over the palette moves aside.
- **A rectangle's corner reads "Sharp" at radius zero.** The corner dropdown offered "Round" beside a radius of 0, which is a sharp corner. The option reads "Sharp" while the radius is zero. Saved files do not change.
- **The full "Start with a shape" prompt leaves once you pick a drawing tool.** It sat over the shape being drawn. It comes back on Select when nothing is drawn.

### Changed

- **The toolpath dialog stays off the shapes you pick.** It opens on whichever side of the window covers less of the drawing, so the shapes it asks you to click are no longer hidden under it. A drawing that fills the window is still partly covered on either side.
- **The top bar's "Settings" is now "Machine".** It opens Machine Settings, which is what its tooltip has always said.
- **"Send G-code" is now "Send to machine".** Its tooltip says where the program can go: over USB in Chrome or Edge, or into gSender, ncSender or GEditor.
- **The start screen has an "Import a file" row** under Open File, for SVG, DXF, STL and pictures. It runs the same importer as dropping a file on the window.
- **A manual tool change stops the program.** A job that needs a cutter swap now has an active M0 at each change, so the machine pauses for it. Machine Settings has a switch, "Pause at manual tool changes (emit M0)", on by default; turn it off to get the old commented-out M0. The built-in sender pauses once at each change, not twice.
- **A narrow desktop window is told its width.** On a computer, a window under 900 px wide (the editor's minimum width, which was 1024 px) used to get "open RapidCAM on your computer"; it now says how wide it is and to widen it, or continue anyway. Phones keep the original message.
- **Generate G-code now shows you where a problem is.** The pre-flight list on the main export
  screen lights the shapes a finding names on the canvas while the dialog is open, the same way
  the per-toolpath export already did, and clicking a finding highlights just its shapes. Before,
  the same error looked different depending on which button you pressed.
- **Pre-flight messages name the toolpath.** An out-of-bounds, rapid-through-stock, over-deep or
  fast-plunge finding now says which toolpath it is in (`in toolpath "Outline"`), not only a G-code
  line number, and the out-of-bounds fix now says where to make the stock larger: Settings.
- **Laser pre-flight lights the shapes a finding names**, the same as the mill export does.
- **The welcome screen and example cards say what things are in plain words.** The welcome
  paragraph, the About text and nine example cards no longer lean on CAM terms such as "fully
  constrained", "reflow" or "kerf-compensated"; each one now says what the example shows. Translations
  are updated to match.
- **Shortcuts show ⌘ on a Mac.** Undo, redo, the shortcut reference, and the Design Tree tooltip now
  read ⌘ instead of Ctrl on a Mac. Hints about holding Ctrl while you drag, such as "hold Ctrl to
  skip snapping", keep Ctrl, because that is the key the tools read.
- **Related tools share one slot on the palette.** The line, rectangle and circle families, the corner and trim pairs, and the transforms each take a single button. A small corner mark, or pressing and holding for half a second, opens the rest, and the slot shows the tool you used last. The palette has eleven buttons instead of twenty-four. Keyboard shortcuts are unchanged.
- **The next step stays on the canvas until the first toolpath exists.** One line over the canvas points at + Add Toolpath and Generate G-code. The full prompt still appears on a blank drawing. On the Toolpaths tab, a line above + Add Toolpath says how many shapes it will cut when shapes are selected.
- **The stock shows on the Design tab.** A read-only line gives its size, with a link to Project Settings.
- **Disabled Generate G-code and Send to machine look disabled.** They lose their fill, gain a dashed outline and dim their label, so they no longer look like buttons that did not respond. The label still meets the WCAG AA contrast rule.
- **The status bar's Select hint is shorter.** It reads "Drag to move · Shift+drag to select a box · ? lists all shortcuts". Ctrl+click and double-click are listed in the ? shortcut overlay.
- **"Under-constrained · N free" now reads "free to move".**
---

## [2.6.0] — 2026-10-14

### Added

- **Save to rcamhub can now save a new version of a design you already have there, instead of
  making a copy.** Open one of your designs from its rcamhub page with *Open in RapidCAM* — drafts
  included, which the public link could never open — edit it, and Save to rcamhub offers the next
  version, with who can see it and a line for the version history. If a newer version was saved
  from another device since you opened it, nothing is overwritten: the dialog says so and offers
  to save yours as a new design. A design you create from RapidCAM is linked the same way, so the
  next Save updates it rather than making a "-2". Title, category, licence and tags are still
  edited on rcamhub.
- **The start screen can list your rcamhub designs.** Once you have been here before, or are
  signed in, the Recent list gains an *rcamhub* tab beside it: your five newest designs, drafts
  included, with their status and when they last changed, and a link to the rest. Opening one
  gets it ready to save a new version back. Signed out, the tab is a single "Sign in to see your
  designs" row, offered only where signing in can work; a first-time visitor sees nothing new.
  The rcamhub link at the top also shows who you are signed in as.
- **A design opened from rcamhub stays linked across a page reload.** Reload and choose
  *Restore Unsaved Draft*, and Save to rcamhub still offers the next version of that design
  rather than a copy. The link is kept inside the draft itself, so it can only ever come back
  with the document it belongs to; a draft restored from another tab no longer inherits the
  link of whatever this tab had open (it used to keep it).
- **The export check now warns when a rotary shape runs more than once round the cylinder.** A
  100 x 180 mm rectangle on a 50 mm bar (157 mm round) exported A0 to A442 with nothing said, and
  the cutter lapped over its own start. A flat job that runs off the stock is an error; the wrapped
  direction had no such check, because it leaves the program as degrees. It is a warning, and only
  for shapes that close on themselves, text and pictures: a spiral cut on purpose, like the shipped
  rotary dowel's helix, stays quiet, and so does a shape exactly one turn round.
- **Fields in the toolpath dialog now explain themselves where they were silent.** Hover for a
  plain-language line on Lead-in and Lead-out, tool type, tool number, spindle speed, safe Z, the
  tab count, spacing and height, chamfer width, bevel side and sharpen corners, V-carve pitch,
  relief's invert and roughing pass, facing's skim and rows, and the laser's feed, power, passes,
  kerf, air assist, overscan, line interval, dot pitch, minimum power and invert. Machine Settings
  now says what the post-processor is and what the tool-changer box does when it is left unticked.
  In English, French, Spanish and Chinese.
- **Two new examples: a round-bar center finder, for a mill and for a laser.** A plate with a 90°
  corner, an L-shaped fence whose lips hug the bar, and a slot along the corner's bisector, all sized
  from two variables (`barMax` and `barMin`), so changing the bar sizes resizes the whole thing; four
  small pin holes register the fence to the plate so its contact faces stay on the slot's line. Both
  are in the start screen's example list. One document has one machine type, so the mill and the
  laser versions are two files.
- **The start screen has the rcamhub link.** The same rcamhub button the editor's top bar has now
  sits in the start screen's header, beside the language menu, and opens the hub's home page.

### Changed

- **The language button shows the language's own name.** It said "Auto", or a two-letter code; it now
  reads "English", "Español" and so on, the same way whether you picked the language or left it on
  Auto. The globe in place of a flag still marks Auto, and its tooltip says which language that is.

### Fixed

- **Snapping to a corner that is also another arc's quadrant no longer leaves the point
  unattached.** Where two snap points shared one spot, the one drawn last won — and the
  quadrant and midpoint snaps carry no constraint. The cursor showed a snap, the point landed
  on the corner, and nothing held it there. The point that can be constrained now wins when
  it is under the one that would have been picked.
- **"Under-constrained · N free" no longer counts a repeated constraint as removing a
  freedom.** The figure was variables minus equations, so a sketch that says one thing twice
  (a Reuleaux triangle's third arc is implied by the other two) read one too few — and the
  dimension tool could refuse to size a shape that still needed it. It now counts independent
  constraints, which is what the blue/white colouring already did.
- **Typing a point's coordinate (Ax, Cy, …) in the Properties panel now moves the point
  where you typed it**, carrying whatever is attached with it. It used to move a connected
  sketch only a few percent of the way and leave the field showing the number you typed. A
  position the sketch cannot take is refused and rolled back, with a message, rather than
  half-applied.
- **"+ From Selection" in the toolpath dialog now says why when it adds nothing.** With nothing
  selected, with only shapes that kind of toolpath cannot use (an open line for a pocket), or with
  everything already added, the button did nothing and gave no sign it had heard you; two
  visitors clicked it eleven times between them. It now says which of the three it was.
- **The usage-error log no longer fills with a harmless browser notice** ("ResizeObserver loop
  completed with undelivered notifications"), which was its most frequent entry and hid the real
  ones. Only the notice itself is dropped; a different error that mentions it is still reported.
- **The analytics question no longer covers a dialog's buttons.** It is a pop-up that paints
  above anything that is not itself on top, so at 1366 x 768, a common laptop size, it sat on New
  Project's Cancel and Create Project, and a first-time visitor could not press the button they
  had just opened the dialog for. It now steps aside while any dialog is open and is back, ready
  to answer, when the last one closes.
- **A hole picked for an outside profile is now called a hole.** Import a plate with holes and
  press Add Toolpath: everything is selected and the default is Profile (outside), and the export
  check said "sweeps through rectangle ... space the geometry, cut the parts in separate setups, or
  profile with a smaller tool", none of which is the fix. It now says the shapes sit inside the
  plate, that an outside profile leaves each as a loose plug, and that they want Profile (inside)
  in a toolpath of their own, and the dialog says it beside the shape list, before Apply. Still an
  error, as before; two parts that really are too close together are reported as they were.
- **The picture dialog talks about carving when the project is a router.** Dropping a picture on a
  flat-mill project opened "Adjust Image for Engraving" and said "stronger burn", which are a
  laser's words. A router now reads "Adjust Image for Carving" and "Dark = deeper cut"; a laser is
  unchanged.
- **In the desktop app, "Allow analytics" now does what it says.** The installers were built
  without the analytics project key, so the consent banner asked permission to send usage data and
  then sent nothing, whatever you answered. Installers from this release on are built with the key.
  Nothing changes if you decline or have Do Not Track set, and nothing is sent until you allow it.
- **The 2-D preview and the run-time estimate no longer go stale when a flood-fill pocket's outline
  moves.** A pocket named by picking an area (every flood-fill pocket), or one with islands, was left
  out of the key that tells the preview and the estimate when to redraw, so after the outline moved
  they showed the old shape while the program itself was right.

---

## [2.5.0] — 2026-10-09

### Added

- **RapidCAM is now available in Spanish (Español).** The whole interface, the help,
  the lint findings and the examples are translated, in the informal "tú" register and
  with Spain's CNC vocabulary (fresa, paso lateral, en concordancia / en oposición,
  cota, mártir). It is chosen from the language menu, or picked automatically from a
  Spanish-language browser (`es`, `es-ES`, `es-MX`, …). The Microsoft Store package
  now declares `es-ES`, so the next Store submission needs a Spanish listing.

### Changed

- **The Microsoft Store package now declares Simplified Chinese as `zh-Hans-CN`.** 2.4.1
  declared the legacy tag `zh-CN`, which Partner Center treats as a separate language,
  "Chinese (China)", and asked for a second Chinese listing beside "Chinese (Simplified)
  (China)". With `zh-Hans-CN` the one Simplified Chinese listing covers it.

### Security

- **Updated `proxy-addr` to 2.0.8** (a critical alert for IP spoofing through an
  IPv4-mapped IPv6 trust subnet). It is a transitive dependency of the MCP server's HTTP
  machinery, which RapidCAM does not use (the MCP server runs over stdio) and the desktop
  app does not ship, so nothing was exposed; the lockfile is clean anyway.

---

## [2.4.1] — 2026-10-06

### Changed

- **The Microsoft Store package now declares French and Simplified Chinese, like the app
  itself.** The app has been translated into both for a while, but the Store build said
  English (United States) only, so the Store showed RapidCAM as English-only. The Store
  listing text for both languages is in `ops/STORE_LISTING.fr.txt` and
  `ops/STORE_LISTING.zh-CN.txt`, and a test keeps the declared languages in step with the
  app's own, so a language added to the app cannot be left out of the package.

### Added

- **Surfacing the spoilboard with no bed size set now says so, instead of exporting an
  empty program.** Choosing "The spoilboard" under Skim needs your machine's bed size
  (Machine Settings, Bed travel X and Y), but that field is optional and its note said
  blank was fine. Without it the export preview read "No toolpath motion, ~0 s", its only
  warning was about the tool changer, and the program was a single comment. The Facing
  dialog now shows a red note when the spoilboard is chosen and no bed size is set, the
  pre-flight check reports an error naming the toolpath and the two fields, and the bed
  size note in Machine Settings says the spoilboard needs it. Facing the blank is
  unaffected: it never needed a bed.

### Fixed

- **A facing pass was labelled "Drill" in the exported program.** The header comment came
  from a chain of tests that ended in "Drill", so any toolpath type it had not been taught
  was called a drill, and facing was added after it was written: a spoilboard skim read
  `; --- Drill "Facing 1" ...`. It now says "Facing". The labels are a table that has to
  name every toolpath type, so a type added later cannot borrow another's name.

---

## [2.4.0] — 2026-10-05

### Added

- **Two-sided jobs now warn when a registration pin would be bored into the part.** A pin
  hole goes through the whole stock, so one that falls inside the part is a hole in the
  finished part. The default pins sit 15 mm in from the blank's edges, which is inside any
  part with less than about 18 mm of blank round it, and nothing said so. The check
  compares each pin, including the hole's own radius, with the outline of every Profile
  (outside) toolpath, on either face, and says to move the pins into the waste (Pin inset
  from edge) or use a bigger blank. With no outside profile there is no outline to compare
  against, so it says nothing.

- **The export check now warns when a Drill hole will not be the size you drew.** Drill
  plunges once at the centre of each circle, so the hole is as wide as the tool, not the
  circle: a 10 mm circle drilled with the default 6 mm tool exported a single plunge and a
  6 mm hole, with nothing said. The check now names the toolpath, the circle sizes and the
  tool, and says how to get the size you drew (a tool that matches, or Profile (inside)).
  A circle smaller than the tool is reported too, since the hole comes out bigger than
  drawn. It is a warning: drilling a smaller pilot hole and cutting it to size afterwards
  is ordinary, so a circle that another toolpath in the job also uses is left alone, and
  0.1 mm either way is allowed. None of the shipped examples triggers it.
- **The export check now warns when a pocket clears a shape you meant to leave standing.**
  Pick a rectangle and a circle inside it under "Pick the outlines yourself" and the
  program cuts the circle away too: it is a second outline to pocket, not an island, and
  nothing said so (measured by sweeping the tool over an exported program's floor: the
  circle's whole area was cut). The check now reports a picked outline that lies inside
  another, and says how to leave it standing: set "What to cut" to "Click inside an area
  (flood fill)" and click between the shapes, where anything enclosed is an island
  automatically. It is a warning, because clearing both is sometimes meant; a shape marked
  as an island, or a flood-fill area, never triggers it. The pocket help used to say
  islands were detected automatically; it now says where they are.

### Fixed

- **The Flip Spacer Block example no longer bores its registration pins into its own
  part.** It leaves 12 mm of blank round the part but used the default 15 mm pin inset, so
  both ⌀6 pin holes were inside the part, tangent to its edge. The pins now sit 6 mm in,
  3 mm clear of the part and 3 mm from the blank's edge. A copy you already saved keeps
  its pins; the new check above will tell you.

- **The Two-sided setup dialog's pin fields no longer run together.** With Dowel pins
  selected, "Pin diameter", "Pin depth into spoilboard" and "Pin inset from edge" ran on as
  one line of text with each box on the line below, so it was hard to tell which box
  belonged to which label. The dialog showed those three rows with a style that deleted
  their own layout; they are laid out like the rows above them now. Nothing about the
  pins' values or the program changed.

- **A circular pattern can no longer stack every copy on the original circle.** The
  Circular Pattern dialog opens with its centre set to the middle of whatever is selected,
  which for a single circle is the circle's own centre. Pressing Create with that made six
  circles in exactly the same place, with no message: it looks like one hole, and a Drill
  toolpath on it plunges the same hole six times. The dialog now refuses, keeps itself open
  and says the centre is the circle's own centre; type the centre of the ring instead. The
  Linear Pattern dialog already refused its equivalent, a step of 0. A rectangle patterned
  about its own middle is still allowed: that makes six different outlines, not six
  stacked ones.
- **"Save to rcamhub" on an address that cannot sign in now says so.** Signing in to rcamhub
  only works from addresses registered with the hub (rapidcam.app, the desktop app, and the
  staging and local-development addresses). From any other, such as the address of a Vercel
  deployment or preview, the sign-in window opened on a bare
  `{"code":400,"msg":"invalid redirect_uri"}` page that nobody could act on. The Save to
  rcamhub dialog now says, before opening anything, that sign-in is not set up for that
  address, and to save the design as a file there, open it at rapidcam.app and save from
  there; the Sign in button is disabled. A disabled dialog button of this kind (the Sign in
  button, also while it waits) now also looks disabled; it used to stay bright blue.
- **The origin pickers in New Project can be read.** The three dropdowns that say where
  your machine's zero is (X, Y and Z) shared their row with a diagram and a label column
  made for "Project name", which left each about 66 px wide: the Z picker read "Top a"
  instead of "Top of stock", so a beginner could not see their own choice without opening
  the list. The rotary Z0 picker ("Rotary centre (axis)") and the Machine type picker
  ("CNC Mill — Rotary / 4th axis") were cut off the same way. The axis rows now use a
  narrow label, and those two put their label above a full-width picker. A browser test
  measures each picker against its longest option, in English and French.

---

## [2.3.0] — 2026-10-05

### Added

- **Drop a file on RapidCAM to open or import it.** Drag a `.rcam` design, an SVG, a DXF, an
  STL or a picture onto the window and it opens or imports exactly as the matching File
  menu item does (including the units question for a DXF or an SVG that doesn't say what
  size it is). A design dropped on the start screen opens and closes the start screen. A
  file RapidCAM can't read is turned away with a message; before, some browsers would
  have replaced the editor with the file. Dropping while a dialog is open is refused, and
  with several files only the first one RapidCAM understands is used.

- **A new drawing now says what to do first.** On an empty drawing, a quiet note over the
  canvas names the three steps: draw a shape (with the shortcut keys for rectangle, circle
  and line), or bring a file in, then open the Toolpaths tab, add a toolpath and generate
  the G-code. It disappears as soon as there is a shape or a toolpath, and never takes a
  click.

- **A phone now gets a page it can use.** Opening RapidCAM on a phone used to show a
  dead-end "open this on a desktop" card, in English whatever the language. It now says
  what RapidCAM is, has a "Send me the link" button (the phone's own share sheet, so the
  link can go to your own mail or messages; a design link keeps its design) and a link to
  browse designs on rcamhub.com, in English, French and Chinese. "Continue anyway" is
  still there for a tablet with a keyboard.

- **The export screen now says when your program asks for a tool change you may not have.**
  "Automatic tool changer" is on until you say otherwise, so a first program starts with
  `T1 M6`. A machine with a changer needs that; a plain GRBL controller does not
  understand it and stops on that line with "error:20", which on its own gives no hint
  that a setting is the cause. Until Machine Settings has been saved once, the pre-flight
  check now adds a warning naming the line and the checkbox. Saving the dialog (ticked or
  unticked) is the answer and the note goes away. The default itself is unchanged: leaving
  out a tool change on a machine that has a changer would cut with the wrong tool, which
  is worse than a program that stops.

- **Tell the app how fast your machine moves, for a closer run-time estimate.** Machine
  Settings has three new optional fields for a mill: rapid speed X/Y, rapid speed Z, and
  acceleration (in GRBL, `$110`–`$112` and `$120`). With them, the time on each toolpath,
  on the export screen and in the G-code header counts what slowing for corners and
  turning round really costs, which matters most on small, detailed work. Left blank,
  nothing changes: the estimate still assumes the machine always moves at full speed, and
  its tooltip now says so. Relief toolpaths and laser jobs keep that plain estimate. It is
  still an estimate, and an optimistic one: a real controller cannot look ahead as far as
  the app does, so a real run can take longer.

- **Let RapidCAM lift the tool over your clamps.** Machine Settings has a new optional field,
  "Highest safe retract above stock". Left blank, nothing changes: a travel move across a
  clamp is only reported as an error, as before. Give it a height your machine can safely
  reach and a toolpath whose travel would hit a clamp is raised just high enough to clear
  it (the clamp's top plus 2 mm), never above your limit, and the G-code says so in a
  `; NOTE:` line. The only thing that changes is that height, so a toolpath that plunges
  from it at plunge speed (a drill does) starts the plunge higher and takes a little
  longer; the time estimate counts it. A cut that runs into a clamp, a clamp with no
  height set, and a clamp taller than your limit are still errors, and the error now
  says which. It is not applied to the mirrored side of a two-sided job, to an
  inlay's plug, to rotary jobs or to lasers. The check is still tip-only, so a wide collet
  or a clamp taller than the tool's stickout can still touch.

### Changed

- **A 3-D relief's time on its toolpath card now says it is a rough figure.** The time
  shown is the length of the scan divided by the feed rate, worked out without looking at
  the image. It leaves out the plunge and lift every time the scan breaks, so a relief with
  steep walls can take about twice as long as the card says (the medallion example shows
  about 42 minutes and its program takes about 84), and one with large blank areas can take
  far less. The tooltip on those cards now says so, and the export preview still shows the
  exact time. These cards also do not use the machine speeds from Machine Settings.

### Fixed

- **A picture you drop or import now fits your material.** It was sized from the sheet
  around the stock instead of the stock itself, so on a 120 mm laser blank a picture arrived
  132 mm square, bigger than the material, and the first export ended in a red "85,546 moves
  travel outside the stock". A picture is now 80% of the blank's shorter side, centred on the
  blank (the whole surface for a rotary job), keeping its shape; you can still set an exact
  size in the properties panel. An imported 3-D model keeps its true size and is now centred
  on the blank too.
- **The Parametric Box example now keeps cutting all the way through when you change the
  material thickness.** Changing the thickness resized the end panel as advertised, but
  the cut depth was a typed number, so 12 mm ply was cut 9.5 mm deep: pre-flight caught it
  (the tabs never free the part), yet the one edit the example exists to show needed a
  second manual fix. The depth is now `-(stock + 0.5)`, the way the box-joint example
  already does it, and a test changes the thickness from 3 to 18 mm and checks the panel,
  the depth and the posted program each time. A copy of the example you already saved
  keeps its typed depth.

- **Choosing V-Carve now shows the V-bit on the Tool line straight away.** The toolpath
  dialog switches the cutter to a 60° V-bit when you pick V-Carve (the type's description
  says "Needs a V-bit"), but the collapsed Tool line kept reading "End Mill · ⌀6.00 mm"
  until you opened and closed the section. The toolpath you got was always the V-bit; the
  line next to it said otherwise. It now updates when the type changes, and back again
  when you pick a type that doesn't need one.
- **An imported SVG now lands in the middle of your stock.** It used to arrive in the
  bottom-left corner of the sheet, which is not the corner of the material: the stock sits
  inset from it, so the drawing lay beside the blank and a toolpath on it cut nothing,
  with no hint why. It is now centred on the stock (on the whole surface for a rotary
  job), with room round it for an outside profile. The import still arrives selected and
  grouped, so it moves as one. DXF import is unchanged: it still puts the drawing's
  origin at the stock's corner.
- **Over several clamps, the error now quotes the tallest.** When one move crossed more
  than one clamp, the "needs Z ≥" figure came from whichever the check met first, so a
  5 mm clamp listed ahead of a 15 mm one told you 5.
- **The page now says which language it is in.** After switching to French or Chinese, the
  page still declared itself English to the browser, so screen readers, spellcheck and
  hyphenation treated the text as English. It now follows the language menu, and your
  system language when the setting is Auto.
- **FluidNC error messages no longer knock a job out of step.** FluidNC prints
  `[MSG:ERR: ...]` next to a real error and, at times, on its own (a configuration
  warning, for example). The app counted that line as the controller's answer to the line
  it had just sent, so after one such message every later answer was matched with the wrong
  line, and the job ran a line ahead of the machine. Only `ok`, `error:` and `ALARM:`
  answer a line now; the message still appears in the console.

---

## [2.2.0] — 2026-10-03

### Added

- **Multi-select in design tree.** Support Shift-click range selection and Ctrl/Cmd-click
  multi-selection across tree nodes. A range follows the order the tree shows and leaves
  out hidden objects (the two ends you click stay selected, hidden or not), so it does not
  quietly pick up geometry you cannot see. Shift-click on a group's label selects the whole
  group, and keeps the whole group when the range starts or ends inside it.

### Fixed

- **Synchronize project title when saving to rcamhub.** Ensure the serialized `.rcam` payload embeds the chosen design title as `name`, and update the active project title for unsaved projects upon successful cloud save.
- **STOP in the machine controller now ends the job at once.** The machine always
  stopped, but the app kept treating the job as running for up to 30 seconds and
  then reported a "timed out" error. Worse, the commands sent next (Unlock, a jog)
  could be answered with the wrong reply, so the last one looked as if it had
  failed. A job stopped from the controller now ends immediately and the replies
  that follow stay with the right commands. A command cut short by STOP (such as a
  touch-plate probe) sends nothing afterwards, and a jog that fails is reported
  instead of being dropped silently.
- **A job that stops on an error now holds the machine.** When a job stopped on an
  error or a timeout, the app stopped sending lines but the controller carried on
  with the moves it had already queued (about 16 in a stock GRBL), spindle running,
  under a message saying the job had stopped. The app now sends a feed hold, so the
  machine stops where it is and keeps its position. The dialog says so, and keeps
  Start off while the machine is moving, homing, held, or waiting at a door or a
  tool change, so a held machine cannot be restarted by accident.
- **A slow move no longer causes a false timeout.** A controller holds back its
  reply while it has a lot of moves queued, which can take longer than any fixed
  wait. The app now keeps waiting while the controller reports that it is busy, and
  gives up when the controller goes quiet, or reports itself idle with a reply still
  owed.
- **Unplugging the USB cable is noticed.** The dialog flips to Disconnected, and a
  running job ends at once with "USB device disconnected" instead of waiting to time
  out.
- **The position readout keeps up with the machine.** Status is requested four times
  a second while the machine moves and once a second when it is idle (2.1.2 asked
  once a second all the time). A controller that reports a `Tool` state
  (grblHAL, during a tool change) now has it shown instead of dropped.
- **The controller console shows what was typed, not what it parses to.** A `<` in a
  command or in the controller's reply was read as the start of HTML.
- **Browser notices in the Serial dialog are translated, and say the right thing.**
  The Firefox notice and the "no Web Serial" message, including their links, are in
  French and Chinese (the French link read "ou l'RapidCAM desktop app."). A browser
  with no Web Serial now gets the "unsupported" message and a disabled Connect
  button, not an "experimental" notice above a button that fails.
- **Selecting parts of several groups no longer shows one group's panel.** A
  selection that took one member of a group and all of another, or a group's member
  together with loose shapes, showed the panel for just the first group, with
  Ungroup and Select All acting on that group alone. The Properties panel now says
  "Selection · N entities" and that it reaches into N groups (English, French and
  Chinese); Ungroup and Select All return when the selection lies inside one group.
- **Desktop app, development builds and installer.** The live MCP server that
  `npm run desktop:dev` starts no longer crashes the app when its port is taken,
  answers only requests addressed to localhost, and no longer clears redo when a
  tool call fails. The installer no longer carries the server's file.

---

## [2.1.2] — 2026-09-29

### Fixed

- **Desktop startup crash in packaged app.** Lazily dynamic-import `mcpLive.js`
  only in development (`!app.isPackaged`) so the packaged installer does not
  attempt to load unpackaged `@modelcontextprotocol/sdk` and `zod` dependencies
  at launch.
- **Serial control: tool changes and status reports.** A "T" followed by digits inside
  a comment or another word (such as `G21 (T5 Torx cut)`) is no longer taken for a
  tool change: only a real tool word, or the manual tool-change comment RapidCAM
  writes itself, counts. A "<" in an ordinary reply is no longer mistaken for the
  start of a status report, and a status report naming a machine state the app does
  not know is ignored instead of shown. The Firefox notice is translated (French and
  Chinese).

---

## [2.1.1] — 2026-09-29

*Never published: the packaged desktop app could not start (see 2.1.2). What it
changed first reached users in 2.1.2.*

### Added

- **Live MCP server for the desktop app.** An experimental live MCP server
  (`mcpLive.ts` / `npm run desktop:dev`) allows AI assistants to inspect open
  documents, screenshot the canvas, create geometry, undo/redo, and post
  G-code directly against the active desktop window.

### Fixed

- **Web Serial streaming & synchronization.** After the port opens the app now waits
  one second for the controller to finish booting, then sends a soft reset together
  with its first status request (it used to send a newline). Status is requested once
  a second instead of four times a second, and a command waits up to 30 seconds for
  its reply instead of 5. Status reports are picked out of the incoming data instead
  of waiting for a line end, commands are written one at a time, a jog now reports
  the controller's reply, inline comments are stripped before streaming, and a
  controller error is recognised in any letter case. The port is opened with the
  browser's defaults: the data bits, stop bits and parity are the same (8, 1, none)
  but the serial buffer is the browser's 255 bytes, where the app had asked for 8 KB.
- **Firefox notice and wording in the Serial dialog.** Firefox users now see a notice
  that Web Serial there is experimental and may have trouble talking to CNC
  controllers on Windows. The message for a browser with no Web Serial now says it
  works in "Chrome, Edge, or Chromium-based browsers"; it used to name Firefox.
- **Chamfer depth setting hidden.** The Depth field in the toolpath dialog is
  hidden for chamfer ops since depth is determined by bevel width and tool angle.
- **3D preview simulation state on close.** Closing the 3D panel mid-simulation now
  properly resets simulation state so subsequent rebuilds are not skipped.
- **Tabs on overlapping regions and circles.** Corrected tab region membership for
  overlapping tabs (avoiding false cut notches) and enabled tab bridging on
  circular profile toolpaths.
- **Round pocket 3D preview sizing.** Fixed round pocket preview double-insetting
  boundary by tool radius.

---

## [2.1.0] — 2026-09-27

RapidCAM in French and Simplified Chinese; fixes for connecting to a machine; a
tidier start screen; the tool strip in Firefox; a way to the desktop app from
the web; an update notice in the desktop app; and the first release built for
the Microsoft Store. (2.0.1 was never released; its changes are here.)

### Added

- **Perforated laser cuts.** A `perforate` setting on a laser cut toolpath
  leaves short beam-off gaps along the line instead of severing it
  continuously — a dashed tear line for a coupon-style sheet, or a few wide
  gaps that hold a freed piece in place until you snap it out. It's the beam
  analogue of a mill's tabs (the same count/spacing placement), but a beam has
  no Z to lift over a bridge and no radius to eat into the gap, so the gap you
  ask for is the gap — and the bridge — you get.
- **RapidCAM in French and Simplified Chinese.** The interface — menus, panels,
  the toolpath dialog, tool hints, messages and dialogs — is available in French
  (`fr`) and Simplified Chinese (`zh-CN`). It follows your browser or system
  language automatically, and the language menu in the top bar (or on the start
  screen) changes it at any time. Still in English for now: the User Guide
  (help), the pre-flight check's findings, and the comments written into the
  G-code itself. Saved files are unchanged — a design made in French opens the
  same in English.
- **A way to the desktop app from the web.** Help ▸ Download the Desktop App,
  and a line in About. When a browser can't connect to a machine over USB (no
  Web Serial, e.g. Safari), the message now also offers the desktop app, which
  connects from any computer. None of this appears inside the desktop app itself.
- **The desktop app tells you when there's a newer version.** Installed from
  rcamhub.com, it checks once a day and shows a small "RapidCAM x.y.z is
  available" note with a Download link; "Later" hides it until the next version.
  The Microsoft Store version updates through the Store instead.

### Fixed

- **Connecting over USB no longer sticks on "Disconnected".** An Arduino GRBL
  board resets when the port opens and missed the only status request, so the
  window never saw it answer. The app now keeps asking until the controller
  replies, and says "Port open — waiting for controller" meanwhile, which also
  tells a wrong baud rate apart from a port that failed to open.
- **A job the controller rejected is no longer reported as "Job completed!".**
  When the controller answers a line with an `error:` or `ALARM:`, the machine
  window now says which line stopped the job and what the controller said.
  Stopping a job yourself says "Job stopped."
- **The 3D preview and G-code export can no longer hang.** If the background
  worker that renders the preview or generates the program failed, the app
  used to wait forever ("Rendering preview…" never cleared). It now falls back
  to doing the work directly.
- **Tool strip in Firefox.** When the window was too short for one column of
  tools, the second column was hidden under the canvas in Firefox, so tools
  such as fillet, trim and mirror couldn't be reached.

### Changed

- **Microsoft Store version:** the Store package now needs Windows 10 version
  1709 or later on every PC (it was 1607 for x64). Both are long out of
  support. The installers downloaded from rcamhub.com are unaffected.
- **A tidier start screen once you have projects.** Your recent projects are
  now a plain list directly under New and Open, instead of a small scrolling
  box, and the separate "Resume Last Project" card is gone (it was the first
  recent project again). The screen always fits the window: before, it could
  run past the bottom, with three things scrolling at once. Now only the
  examples scroll. Dates read the same way down the list ("3 days ago",
  "Sep 16"), and the CNC/Laser label on each example sits under its name
  instead of on top of the drawing. Returning users get a short "Welcome back"
  in place of the introduction.

---

## [2.0.0] — 2026-09-25

A major version for three reasons at once: the name, the address, and a desktop
app. Nothing about the `.rcam` format changes — files from 1.x open unchanged.

### Highlights

- **RapidCAM again, at [rapidcam.app](https://rapidcam.app).** The app is
  RapidCAM everywhere you see it, and lives at `rapidcam.app`. Old addresses
  (`app.rcamhub.com`, `www.rapidcam.app`) redirect there, and share links copied
  from them still open their design. The `.rcam` format, its schema URL, and
  rcamhub are unchanged. **Settings, the tool library and autosave do not move
  with it** — browsers keep each address's storage separately — so bring work
  across as `.rcam` files. The command-line tool is now `rapidcam`
  (`rapidcam validate`, `rapidcam post`, …) and the MCP server is `rapidcam`.
- **A desktop app** for Windows (x64 and Arm, one installer each), macOS 13+
  (Intel and Apple Silicon in one download, plus a separate build for macOS 12)
  and Linux (AppImage and .deb). It is the same app; what it adds is
  double-click to open a `.rcam` file — Save then writes back to that file — and
  a port picker for connecting to a machine over USB. Installers are not yet
  code-signed, so Windows shows an "unknown publisher" warning.
- **rcamhub, from inside the app.** Open a published design with a `#hub=` link,
  save the open design to your rcamhub account (File ▸ Save to rcamhub…), and
  remix someone's design with its lineage recorded. Signing in happens in a
  small rcamhub window that asks you to **Connect RapidCAM**; the app then holds
  its own sign-in, which you can disconnect any time under Connected apps on
  your rcamhub account page.
- **Direct machine connection over USB** (Web Serial): a machine controller
  window with a position readout, jogging, Z-probing with a touch plate, and
  streaming a program to the machine.

### Added

- **Five new parametric generators:** Valet Tray, Living Hinge, Sliding-Lid Box,
  Cabinet Shelf / Dado, and Spoilboard / Fixture Grid — each inserts the parts
  and a matching set of toolpaths.
- **Fusion 360 tool library import** (`.tools`, `.json`) from the Tool Library,
  and a search filter over the library.
- **Smart alignment hints** while moving, scaling and dragging endpoints: guides
  appear when geometry lines up with other geometry, and snap to it.
- **Shorter rapid moves between cuts.** Holes, closed shapes and open laser paths
  are ordered to cut down travel between them, for mill and laser programs.
- **Move to Layer** from the canvas's right-click menu, the Design Tree and the
  Layers panel.
- **The welcome screen's examples say what they are for** — a machine (CNC /
  laser) and stock (flat / rotary) badge on each, and filters for both.
- **An interface size setting,** and a Toolpaths panel where only the next useful
  action is highlighted and actions that cannot run yet say why.


- **Experimental Ruida DSP (.rd) export for CO₂/fiber lasers.** RapidCAM can now
  export toolpaths directly to the proprietary Ruida RDC6442/6445 binary format
  (`.rd`), marked prominently as **[EXPERIMENTAL]** in the UI with an operator
  risk confirmation modal before downloading. The binary exporter compiles
  vector cuts, markings/scores, area fills, and greyscale photographic rasters
  directly into scrambled Ruida bytecode (`0x88` move, `0xA8` cut, 5-byte base-127
  micrometer coordinates, 14-bit min/max power, air assist commands, and EOF).
  The implementation is accompanied by a dedicated laser pre-flight linter
  checking for machine bed perimeter overtravel, 0% power, and 0 feed anomalies,
  as well as controller homing corner configuration (Top-Right, Top-Left,
  Bottom-Left) in Post Settings. See [docs/ruida-dsp-export.md](docs/ruida-dsp-export.md).

- **The Pen tool's handle pull honours Shift.** Dragging a smooth node with
  (Shift) held keeps its handles on a 45° step — the way a vector editor
  constrains a handle drag — instead of following the pointer exactly. The knot
  stays where it was clicked and the pull keeps its length, so the pair stays
  symmetric. It is a new `snapAngleSteps` step, not `orthoSnap`: that clamps to
  the nearer cardinal axis, which cannot express a diagonal.

- **A curve chain can now be exploded into its parts.** Exploding a Pen-drawn
  (or Spline) curve turns each straight run into a line and each curved segment
  into a single cubic Bezier — exactly, the parts trace the original with no
  re-fit. Dimensions and constraints anchored to a knot move onto the part that
  now carries it. What is lost, said plainly, is the smooth link *across* a
  seam: each part is independent now, so dragging a handle at a former joint no
  longer turns its partner.

- **The Pen tool understands Alt while drawing.** Alt-click on an already-placed
  node turns it from a corner into a smooth joint and back, and Alt-drag places
  only the forward handle, breaking the pair so the arriving side stays straight
  — the two mid-gesture edits every vector editor offers that the pen lacked,
  forcing a finish, a Select-tool re-pick and a context-menu command instead.

- **Two curves can now be joined into one.** Join used to accept only lines,
  arcs and open polylines, so a curve had to be drawn as one chain in a single
  pass. Joining now keeps the curve: lines and open polylines in the selection
  are carried over exactly, and an arc or circle in the mix is refused rather
  than silently flattened into a cubic.

- **A curve node can be made symmetric.** A symmetric node holds both handles at
  equal length — a "mirror" node — so dragging either side re-balances the other
  to match, instead of keeping its own length as a plain smooth node does.
  Ctrl+click a node and choose **Make Symmetric** from the context menu. The new
  `symmetric` flag is optional on each node, so files written before it load
  unchanged.

- **A Reverse command flips a path's direction.** Select any line, arc, curve or
  polyline and reverse it from the Edit or context menu. For an open path this is
  the only control over where a cut starts and which way it runs — `cutDirection`
  re-orients only CLOSED profiles by winding, and an open curve is machined in the
  order its points are stored. Circles, ellipses and rectangles are refused: their
  direction is not a point order, and the CAM side already normalises it.

- **Pre-flight warns when an area-clearing toolpath is loaded with a round
  cutter.** A pocket or facing pass spaces its rows for the cutter's full
  diameter, because that is the only width it has to go on. A V-bit or a
  ball-nose is that wide only at its widest point, so every shallower pass is
  narrower than the spacing assumes and the rows stop overlapping — a ridged
  floor and walls short of the line, from a program that posted without
  complaint. Every check in this area ran the other way round until now,
  refusing a V-carve *without* a V-bit and saying nothing about a pocket *with*
  one. It is a warning rather than an error, because setting the diameter to the
  width the bit really cuts at that depth makes the numbers right.

- **The 2-D canvas draws the job's cutter paths.** Open a document with
  toolpaths and every operation's path is on the drawing, each in its own
  colour: the offset side, the lead-in arc, the ramps and the tabs. Click a
  toolpath in the panel and its path comes forward — heavier, opaque, and the
  only one showing its rapids as dashed lines, so a drill operation shows the
  order it visits its holes. The paths are backplotted from the *posted
  programs*, not re-derived, so they cannot disagree with the file you send to
  the machine. Selecting a toolpath used to shade the geometry the operation was
  assigned and nothing more, which says what you picked but not where the tool
  goes: a profile looked identical whether it cut inside the contour, outside
  it, or on the line. The assigned geometry dims while a path is selected, so
  the bright line is the cut. A rotary job draws no path — its program wraps Y
  onto the A axis, and a flat XY walk of that is not where the tool goes.

- **The 2-D cutter paths can be toggled off.** The job's paths are on the
  drawing by default, but a dense job — a relief finishing pass is 90k points
  of raster scan — pays real frame time for them and the part can disappear
  under its own toolpath. **View ▸ Toolpaths** shows and hides the overlay.
  The paths are still posted and cached in the background, so turning them
  back on is instant and the picture never falls out of step with the file
  you would send to the machine.

- **Drill toolpaths draw their holes.** A drill posts only plunges, so its path
  had nothing to stroke and the op was invisible until selected. The canvas now
  draws a bit-sized ring and a centre dot at every hole, in the operation's
  colour, whether or not the op is selected.

- **The canvas shows an inlay's two boards, and marks a flip job's bottom face.**
  An inlay now backplots both programs — the pocket, and, dashed while the op is
  selected, the mirrored plug. A bottom-face op of a two-sided job is drawn
  dashed: the drawing shows side A, and side B's program is mirrored about the
  flip axis at export.

- **Relief toolpaths are visible without selecting them.** A relief raster used
  to hide under the image it carves — invisible until you clicked the op. The
  unselected relief now draws faintly over the drawing, a wash of the operation's
  colour, so its extent and scan direction are readable without burying the
  image. The selected relief still comes forward at full weight.

- **The canvas shows a flip job's registration pins.** A two-sided job with
  pins bores dowel holes at the end of side A, but those holes are synthetic —
  built only at export — so no operation carried them and the canvas showed
  nothing. The pin bore now draws at `doc.flip.pins`, in the fixture amber, so
  the registration is visible before cutting.

- **Rotary jobs draw their unrolled path.** The 2-D canvas is the unrolled
  cylinder surface, and the backplot posts the FLAT program (never the wrapped
  A/B-degree one), so a rotary op's XY walk is already in surface millimetres —
  exactly where the tool goes. Both mill-rotary and laser-rotary now draw their
  cutter paths, which previously were suppressed entirely.

- **Per-op path visibility, cut-direction chevrons, and a tool-swath ribbon.** An
  eye on each toolpath card shows and hides that op's cutter path (beneath the
  global View ▸ Toolpaths switch); the focused path draws small chevrons showing
  the TRUE travel direction — climb/conventional winding, lead-in and ramp,
  straight from the posted program — with a dot at the entry point; and
  View ▸ Tool Swath draws the focused tool's swept width as a translucent ribbon,
  so a missed corner or a slot narrower than the bit is visible.


- **The 3-D preview has an orientation triad.** X, Y and Z in the top-right
  corner, turning with the view. The preview orbits freely and had nothing on it
  saying which way was which, which matters here more than in a modelling app —
  the thing being looked at is a piece of stock whose orientation on the bed is
  the whole question.

### Changed

- **A variable's `name` and `expr` are now length-capped in the `.rcam` schema**
  — 64 and 256 characters. `name` carried an identifier pattern but no length,
  and `expr` carried neither, so a schema-valid document could hold a
  ten-thousand-character identifier and a megabyte formula. Nothing typed by
  hand is near either limit (`fingerDepth` is eleven characters,
  `(width - 2 * wall) / (count + 1)` is thirty-two); the caps refuse the
  machine-generated case. These are the format's two free-text fields a
  consumer is most likely to render — rcamhub puts them on a public design
  page — and a consumer should not have to discover that the format itself
  made no promise about their size. **Every other expression field now carries
  the same 256-character cap**: `dimension.expr`, `scalarBinding.expr`, the
  linear/circular/hex pattern count and spacing expressions, and the per-param
  `paramExprs` maps on features and operations. They are all the same free text
  read by the same evaluator, and a schema walk in the tests fails on any
  expression field added later without one. The **param maps are now bounded in
  both directions** as well — `features[].params`, `features[].paramExprs` and
  `operations[].paramExprs` take at most 128 entries with keys of at most 64
  characters, since capping only the values left a document free to carry a
  million one-character keys. A feature's `keyIds` is bounded per entry too —
  64-character keys, 128-character entity ids — but deliberately carries NO
  count limit: generators emit one key per hole or slit and the params driving
  those counts have no maximum, so any ceiling would refuse real spoilboards.
  Also not applied to a polyline's `cornerRadii` or `cornerTypes`, which are
  keyed by vertex id and scale the same way.

- **The toolpath dialog leads with what you are cutting.** The geometry section
  was last, under every feed, depth and pass setting, so on nine of the ten
  toolpath types you scrolled past every number in the dialog to reach the one
  question you opened it to answer. It is now first. The tool settings collapse
  to a single line naming the bit — `End Mill · ⌀6.00 mm · T1 · 18000 rpm` —
  which is what those seven rows were telling you anyway, and the settings most
  jobs never touch sit behind a **Show N more** link in the section they belong
  to, counted for the type you actually picked. A profile went from seventeen
  rows to four and no longer scrolls.

- **The geometry section lists the shapes the toolpath cuts, not the drawing.**
  It used to list every shape in the document as checkboxes grouped by layer, so
  a design with two hundred shapes produced a two-hundred-row list and the three
  that were ticked had to be found among them. It now says what is in the
  toolpath, with each shape removable and lighting up on the drawing as you
  point at it. The full list is still one click away under **Show all N shapes
  in the drawing**, because a shape hidden under another one is genuinely easier
  to tick off a list than to hit on the canvas. Shapes left standing inside a
  pocket are labelled as islands — they had no interface at all before, so a
  file that carried them showed them nowhere while the toolpath cut around them
  exactly as asked.

- **The toolpath type menu draws each type.** The cross-section that explains
  what a type removes was only ever shown for the type you had already chosen,
  which is the one moment you no longer need it. Every type now carries its
  drawing in the menu, so a pocket and a profile can be told apart while you are
  still deciding. The caption below is larger too, and the material the cut
  removes breathes gently so that "what does this take away" is the part that
  moves.

- **A toolpath keeps its colour when you reorder the list.** Colours came from
  each operation's position, so dragging a toolpath to change cut order
  re-coloured every toolpath in the document — the swatch you were following,
  the row you had selected, and the cutter path on the drawing. A colour now
  belongs to the operation; deleting one frees its colour for the next one you
  add.

- **Three toolpath colours were already the interface's.** The first toolpath in
  every document was drawn in `#4aa3ff`, which is exactly the accent blue the
  interface uses for "this is active" — and a shade from the blue that means
  "this geometry can still move". The eighth was the danger red, to within a
  distance no one could see. The seventh was the dimension teal, near enough
  that a cutter path and a dimension line, both thin, were a glance apart on
  every document that has dimensions — which is all of them. All three are
  replaced. Every entry's distance from every colour the app already uses is now
  measured and pinned, and the three that are still closest are all marks that
  are drawn dashed or that vanish when you let go of the mouse.

- **The relief card is a toolpath card like any other.** It had no select
  checkbox, so a relief job could not join a combined export at all, and no
  export button, so it could not be written to a file from the list either. It
  had no colour swatch. Its three rows offered three different sets of actions —
  the finishing pass could not be deleted on its own, which read as a rule about
  reliefs and was an omission. And its tool line had 16 of the 109 pixels its
  text needed, so it read "T…". All four are fixed; the passes are two lines
  each now, the way every other card already was, and each pass carries its own
  colour because each draws its own cutter path.

- **The welcome screen shows its examples.** Twenty-one examples in a box two
  columns wide, of which exactly ONE was fully on screen at a normal desktop
  size — next to a Quick Start column that had the wider half of the card for
  two buttons. The card is wider, the examples take the space, and the grid
  fills as many columns as fit: nine visible at 1440×900, four at the smallest
  window the app will open in.

- **Four more icons that read as letters.** Tangent was a circle with a vertical
  line down its side — the convention, and also a lowercase "d"; it is a circle
  resting on a line now, touching where the eye actually looks. Perpendicular
  was a bare corner, an "L", and now carries the right-angle tick that is the
  whole difference between "these meet" and "these meet square". Collinear was
  two equal dashes, which is a hyphen pair; the segments are unequal with their
  ends marked. The Bezier tool's two fourteen-unit near-vertical handles made a
  slanted "H" — they are short and horizontal now, along the curve's own
  tangents, which is where a handle actually points.

- **Interface icons that drew the wrong thing.** Point on arc drew its point
  five units clear of the arc it was supposedly on — and read as a head and
  shoulders. Trim was a plain `+`, the same shape as the Point tool's crosshair,
  and its own comment described a dash it had never drawn; it is scissors now,
  the way AutoCAD spells it. Three pairs were the same picture: Symmetric and
  "Center horizontally" (both a dashed axis with a box either side), the Ellipse
  tool and the Layers panel's visibility eye, and the Offset tool and the
  Concentric constraint. The centring icons also drew the object *off* the
  centreline, which is the opposite of what they do.

- **Every toolpath type's badge is a badge.** Six of the ten — pocket, chamfer,
  V-carve, inlay, face, relief roughing — had no colour rule and rendered as
  bare grey text beside the four that did, so a three-toolpath V-carve job
  showed two words and one blue pill, encoding nothing.

- **The Design Tree speaks the canvas's colour language.** Constraint rows are
  the amber a constraint badge is drawn in and dimension rows the teal a
  dimension is drawn in, matching the constraint toolbar and the Dimension tool.
  Constraint names no longer clip to "Eq…" and "Midpo…" — the type holds its
  width and the subject beside it does the truncating.

- **Layer colours look like colours.** The swatch was an `<input type="color">`
  whose own chrome ate most of the box, so a white layer and a grey one both
  read as a grey square.

- **Two-sided machining says whether it is on.** It was a button reading
  "Two-sided (flip)…" that looked exactly the same on a two-sided job as on a
  one-sided one — so the Flip Spacer Block example, whose whole point is the
  flip, gave no sign of it from the control named after it. It is now a row
  showing the registration method, with the number of toolpaths cutting the
  second face in its tooltip (and a warning when that number is zero, which
  silently produces one program instead of two).

- **The two job buttons are sorted by what they are.** "Tile for small
  machine…" and "Two-sided (flip)…" sat side by side below Generate and Send as
  two identical buttons, but they are not the same kind of thing: tiling writes
  one file per tile and changes nothing about the document, while two-sided is
  stored on the document and decides what Generate G-code produces. Two-sided
  has moved up with the setup; tiling stays with the exports and is now called
  "Export as tiles…".

- **A toolpath row says what clicking it does.** Clicking one brings its cutter
  path forward on the drawing, and nothing announced that: the row's highlight
  already meant "selected", so it could not tell you the click had gained a
  second meaning. A relief job's individual passes now take that highlight too —
  the card as a whole cannot say which of its two passes, with different tools
  and depths, is the one in front.

### Fixed

- **A malformed `.rcam` could wedge the open path.** `File → Open` does not
  schema-validate, so a field in a shape the model does not expect — a polyline
  whose `points` is a string rather than an array is the common one — threw
  inside `restore` after the loading flag was already set, leaving it latched
  true forever. That silently disabled the unsaved-changes dot and autosave, and
  a file that does not open is already the worst failure; one that does not open
  *and* stops later saves is worse. Opening now catches the failure, reports it,
  and resets the flag, and the polyline guard drops a junk point rather than
  throwing.

- **A shape with non-numeric geometry was dropped in silence.** The same
  unvalidated path lets a coordinate that is a string or missing reach the
  document as NaN, which `restore` discarded without a word — and permanently on
  the next save. A part cut without that feature is a part ruined without a sign,
  the exact failure this format exists to prevent. The post-open warning now
  counts shapes dropped for non-numeric geometry, alongside the ones it already
  counted for missing coordinates.

- **Both of a 3-D relief's optional region fields take a formula, and the
  boundary offset reads in the document's unit.** `reliefWhiteThreshold` and
  `reliefBoundaryOffset` were missing from the shared parameter table, so a
  `paramExprs` entry naming either was dropped in silence — the operation kept
  its plain number and said nothing — while `llms.txt` and the format guide both
  promised an expression per numeric op field. Their dialog rows now carry the
  same ƒx badge and clamp every other numeric field does, and the boundary
  offset, previously a bare millimetre input, converts with the document (an inch
  project showed it millimetres). The threshold clamps to 0.01..1, the range
  `cam/types.ts` documents — safe to cap because an STL heightfield substitutes
  its own `1.01` and never reads the field.

- **A V-bit borrowed by a V-carve stayed loaded for the next toolpath.** A
  V-carve needs a V-bit — its slope comes from the bit's angle — so choosing one
  loads a V-bit for you. Nothing put your own bit back. Load a ¼" end mill, look
  at V-carve, return to Pocket, and the pocket was cut with the V-bit, at the
  V's nominal width, with the link to your library tool quietly broken. The
  dialog now hands your tool back the moment nothing needs the substitute, and
  leaves alone any bit you chose yourself.

- **The unsaved-changes dot appeared for looking at things.** Clicking a
  toolpath to highlight it, opening and *cancelling* a toolpath dialog, or
  running a pre-flight check all marked the project as having unsaved work — and
  the marker never cleared, because clearing the highlight again left a document
  identical to the one that was loaded still flagged as edited. The `●` beside
  the project name is the only thing that says whether Ctrl+S is needed, and a
  false one teaches you to ignore the true one.

- **The 3-D preview's tool label covered the Side A / Side B toggle.** Both were
  pinned to the same corner, and both are on screen at once in exactly one
  situation — simulating a two-sided job, which is when knowing which side you
  are looking at matters most. The pane's chrome now reads as two columns, and
  a new check measures every overlay in it rather than trusting that one
  arrangement looked right.

- **A generated part snapped back to where it was inserted.** Insert a box, drag
  it where you want it, then change one of its parameters — and it jumped back
  to the spot it first appeared in. The feature records the position it was
  placed at so that editing a parameter rebuilds it *where it sits*; dragging it
  moved the geometry without updating that record, so the next edit rebuilt it
  from the stale one. Dragging and nudging now both keep it, and a part moved
  before a parameter change stays put.

- **Deleting the last toolpath left its cutter path on the drawing.** The panel
  stops building rows when the list is empty — sensibly — and the canvas update
  sat after that point, so a document with no operations kept drawing the path
  of the one it used to have.

---

## [1.12.0] — 2026-09-14

### Added

- **Double-click the middle mouse button to fit the drawing.** Zoom Extents, the
  way AutoCAD and Fusion both spell it — the reflex for when the drawing has gone
  off screen. Fitting the whole sketch was the one view command with no shortcut
  at all, and there was no key left to give it: every single letter but one is a
  tool. Middle-drag has always panned; it is now written down in the shortcut
  table too, which it never was.

- **A new example — Parametric Box Panels.** Three flat-pack panels resized
  together by four variables, and the first bundled file to show the three
  parametric channels side by side: a dimension formula for a width or a height,
  a *binding* for a corner radius (which drives all three panels at once and
  draws nothing on the canvas), and `stock` as a built-in, so the end panel
  follows the material thickness set in Settings.

- **Four more new examples**, each covering something no bundled file showed
  before:

  - **Clamped Toolplate** — a thick plate held down by two clamps while a deep
    pocket is cleared. The blank is positioned *inside* a larger work area,
    because the clamps sit on the bed outside the material; the clamps are
    generated, so selecting one offers to edit it rather than treating it as
    anonymous geometry; and they land on a layer marked as workholding, which is
    what makes pre-flight treat them as keep-outs instead of things to cut. It is
    also the first file to use **adaptive clearing** — which is not a better
    default but a trade, several times further to travel, and earns it here
    because 14 mm deep with a 6 mm cutter is exactly where an ordinary pocket's
    cutting load spikes. The plate is never cut free, which is what a fixtured
    job looks like.
  - **Nested Sheet** — six parts on one sheet, and the lesson is order. Every
    hole is bored while its part is still attached to the sheet, and all six
    outlines are cut last: one tool change instead of six, and the sheet stays
    rigid as long as possible. Every part keeps tabs.
  - **Flip Spacer Block** — machined on *both* faces, so it posts two programs
    rather than one. Dowel-pin holes are bored through the stock at the end of
    the first program; the blank is turned over onto those pins to locate the
    second. The outline is cut last, from the second setup, because a part
    released in the first cannot be flipped and relocated.
  - **Block Hole Pattern** — one block definition placed four times. A block is
    not a copy: edit the definition and all four mounting feet change. Each is
    rotated a quarter turn more than the last, so the anti-rotation dowels all
    point inward.

### Fixed

- **A perfectly good drawing could report "Over-constrained / conflicting"
  purely for being large.** Editing one variable that drove two or more parts was
  enough to trigger it, the warning stayed until you happened to edit another
  variable, and the help text then advised deleting one of the constraints
  involved — for a conflict that did not exist. The geometry was never wrong by
  more than a few ten-thousandths of a millimetre; the check that judged it was
  summing every constraint's error into one number, which grows with the size of
  the drawing. It now asks whether any single constraint is unsatisfied.

- **Two bundled examples cut 2 mm past the bottom of the stock**, so opening the
  "ready-to-run" CAM example and pressing Export met a pre-flight warning first.
  One millimetre into the spoilboard is what frees a part; both now do that.

- **The keychain tag example had a hole that was not actually held anywhere.** It
  sat on the tag's centreline by coincidence rather than by constraint, so the
  sketch opened under-constrained. Every bundled example now carries named
  parts, real layers and a description, rather than reading like a test fixture.

- **The Design Tree announced a 45° line as "45.00 mm".** Two of the dimension
  types are angles stored in degrees, and the tree's formatter only recognised a
  third one as angular, so those two were written out as lengths.

- **The same object was named differently in different panels.** A dimension was
  "Line to line" in the Design Tree and "Line to Line" in the properties panel,
  and the gap between two circles was "Gap" in one and "Circle Gap" in the other.
  More awkwardly, the constraint that makes one thing follow another's centre was
  called "Follow centre" by the constraint bar and the tree, and plainly "Center"
  by the properties panel — which reads as something symmetric, and it is not.
  Each name is now written once.

- **Pre-flight could not see a pocket.** The check that catches an operation
  running after its part has been cut free — the one that stops a loose part
  spinning or dropping through the bed — only looked at operations that name
  their geometry directly. A pocket picked by flood-fill names a *region*
  instead, so the commonest case of the mistake was invisible to it. The same
  blind spot hid the warning for machining a clamp and for cutting hidden
  geometry.

- **A feature centred on something else stayed behind when that thing was
  resized.** Type a new width for a lid and the recess centred in it kept the
  old centre — visibly off, and only catching up if you happened to edit
  something else afterwards. Worse, nothing said so: the drawing reported
  *Fully constrained* the whole time, because the check that judges it was
  reading the live geometry while the solver was working from a snapshot taken
  before the edit. Measured on a lid taken from 120 mm to 160 mm, the recess sat
  20 mm out. The two now agree, and the feature re-centres in the one solve an
  edit gets.

- **The box-joint example's fingers were the wrong depth to fit.** A box joint's
  fingers are as deep as the panel they pass through — that *is* the joint — and
  the file declared exactly that as a parameter, then drew 10 mm fingers on 6 mm
  stock. Cut as drawn, they would have stood 4 mm proud. The outline is derived
  from the parameters now, so the two cannot disagree again.

- **The rotary dowel example's wrap seam did not quite close.** Its canvas height
  is the circumference of the dowel, and it was written as a four-decimal
  rounding of it, so a line drawn across the wrapped axis landed fractionally
  short of where it started. Far too small to cut, and still wrong for a file
  whose whole job is to teach that the canvas *is* the unrolled surface.

- **A file that left out a cutting parameter used a stale copy of the default.**
  The stepover fallback was written out by hand in eight places rather than read
  from the documented default, so changing that default would have moved the
  dialog's initial value and nothing else — every operation arriving without one
  would have gone on cutting at the old number, in both the posted program and
  the preview. It only fires for a hand- or AI-authored file, which is exactly
  the case the format invites.

### Changed

- **The authoring guide and `llms.txt` were wrong about angle units**, in the two
  places most likely to be written by a formula or by an LLM. Angles are radians
  everywhere *except* the `angle-x` and `arc-sweep` dimensions, which are stored
  in degrees — and both documents said, flatly, that all angles are radians. A
  file asking for 45° the radians way landed a line at 0.785°: plausible-looking,
  and wrong.

- **Every bundled example is now generated from a checked-in builder**, and
  guarded three ways: each builder must still reproduce its file exactly, the
  directory must be fully accounted for, and every builder must be wired in. That
  last check was added after it found four builders that were committed, were
  type-checked, and were imported by nothing at all — so they had quietly stopped
  matching the files they claimed to produce. A builder nothing runs is worse
  than no builder, because it reads as maintained. The practical effect is that
  the examples can be maintained at all: they had drifted because re-running a
  builder rewrote every internal id, which made regenerating one a diff of pure
  noise.

  The examples themselves gained what a drawing somebody actually made has —
  named parts instead of "Rectangle / Circle / Text", real layers instead of one
  called "Default", a job description, and relationships in place of coordinates
  that only meant anything on the day they were measured.

- **The authoring guide never mentioned `features[]`**, the collection that
  carries re-editable generator output, nor four other property names the schema
  accepts. The schema and the guide are published together and sold as a pair —
  one the machine-readable contract, the other the human- and AI-readable
  reference — so an author working from the reference had no way to know the
  collection exists. Also documented: the laser dithering modes, and a polygon's
  side count.

---

## [1.11.0] — 2026-09-13

### Added

- **Two ways to draw a curve.** The **Pen** tool shapes one with handles, the
  way an illustration program does. The **Spline** tool takes the points the
  curve must pass THROUGH and works out the bend — which is what you need when
  the points are real: measured off a part, read from a table of offsets, traced
  from a scan. With handles alone you cannot say "go through here", you nudge
  until it looks close. Either way it is one object with joints, not a run of
  separate arcs, so it selects, offsets and cuts as one.

- **A curve's nodes can be edited after you draw it.** Add a point, delete one,
  or make a single joint sharp or smooth without changing the rest — the first
  thing anyone reaches for after drawing a curve that is nearly right. Ctrl+click
  picks a node, the same way the select tool already advertises.

- **Ellipses are real objects.** Every route in used to flatten one to a 64-sided
  polygon: a DXF `ELLIPSE` became a polyline, an SVG `<ellipse>` was dropped and
  later approximated, and nothing could draw one at all. Rx, Ry and the angle now
  stay editable, survive a save, and round-trip through both formats.

- **Text can be more than one line**, with an alignment and a row pitch. The edit
  field could not hold a newline at all, so a two-row sign was unreachable
  however well everything else behaved.

- **Union, subtract and intersect closed shapes.** Overlapping shapes always CUT
  correctly — what there was no route to was merging them into one outline you
  can then offset, dimension or fillet. The inputs are kept and marked as
  construction rather than consumed, so nothing is destroyed and CAM does not cut
  them twice.

- **A Point tool, and Zoom to Selection.** Points existed in the format, as snap
  targets and as drill centres, with no way to create one but a DXF import or a
  plugin. The tool stays armed between clicks, as AutoCAD's POINT does, because a
  bolt circle is a run of them.

- **Rotation snaps to 15° while you hold Shift, and the status bar reads the
  angle as you turn.** Free rotation is still what a drag does; Shift
  constrains it, as it does in Illustrator, Inkscape and LightBurn. This is
  also the only way a mouse can land on an exact quarter turn — which matters
  because a rectangle stays a rectangle, with its Width and Height fields, only
  at an exact multiple of 90°. Dragging one "to 90" previously always turned it
  into a plain outline.

- **A dimension that loses the shape it measured is now reported.** Rotating a
  dimensioned rectangle off-axis rebuilds it as an outline, and the dimension
  had nothing left to hold on to — it stopped drawing, stopped driving, and the
  status bar went on saying the sketch was fully constrained. The bar now names
  it, and undo brings it back.

- **Pre-flight catches tabs that cannot hold anything.** Tabs on a cut that
  never reaches through the stock bridge a part that was never freed, so either
  the depth or the tabs is not what you meant. A shallow cut on its own is
  still an ordinary rebate and says nothing.

- **Offset takes an exact distance, and shows the one you are on.** It could
  only be eyeballed: click the entity, click roughly where you wanted the copy,
  and measure afterwards to find out what you got. Type a number instead — in
  whatever unit the document is showing — and the cursor still chooses which
  side, as AutoCAD's OFFSET does. The current distance now reads out beside the
  pointer either way, which Fillet and Chamfer have always done.

- **Offset follows a closed chain.** A shape drawn as several entities joined
  end to end — a box of four lines, or one whose corners were rounded into
  line-and-arc pieces — offset to a single parallel line, because the tool saw
  the one entity you clicked. Hold `Shift` at the second click and it offsets
  the whole ring instead, using the same chaining CAM already uses to cut it.
  Without `Shift` a single entity offsets exactly as before, which matters
  because a lone line's offset inherits its constraints and a closed polyline
  cannot carry them.

### Fixed

- **Trim and Extend could not see an ellipse or a curve** — not refused,
  invisible: hovering one highlighted nothing and clicking did nothing, and
  neither could act as a cutting edge or an extension target for anything else.

- **Trimming a curve left a polyline.** The chain was flattened, cut, and handed
  back as short straight chords. Cutting a chain of cubics yields chains of
  cubics, and it now does — the cut lands on the curve itself and the pieces stay
  curves.

- **A curve imported from SVG arrived as a handful of separate objects**, one
  per cubic segment: impossible to select as one, with nothing holding its joints
  together when either side was edited. A run of them now comes in as a single
  curve.

- **A box-joint panel with an odd number of fingers could not mesh with its own
  flip.** The generator emits one panel and the second is the first turned over,
  which reads the comb backwards — that interlocks only when the reversed pattern
  is the pattern's complement, which an odd count is not. Half the valid inputs
  silently produced two panels that would not go together; it now says so.

- **Exploding, joining or trimming a shape destroyed the dimensions on it.**
  Every corner and edge the dimensions measured was still there, on the pieces
  that replaced the shape, but the dimensions were dropped anyway. They now
  follow the geometry. Trimming was the worst of the three and the hardest to
  notice: it moved the constraints across and left the dimensions behind, so a
  40mm width across a line split at 15mm quietly read 15mm — and a driving one
  then pulled the part to match.

- **Undoing a units change left the drawing in the new unit.** Switching
  between millimetres and inches rewrites any variable written as a bare number
  so it keeps its meaning. Undo put the variable back and not the unit, so a
  variable authored as 10mm returned as 10 inches — 254mm — on the next solve,
  silently, because nothing re-reads a variable until something moves.

- **A generated cutout stayed at the thickness it was made for.** Generate a
  box for 6mm ply, change the blank to 12mm, and the cutout was still 6mm deep:
  the part never came free, and the hold-down tabs the generator added were
  bridging something that was never loose. Every generator did this. The cut
  now follows the blank.

- **Saving a file you had just opened rewrote every toolpath in it.** The data
  was identical, but the fields inside each operation came back in a different
  order, so version control saw a change to a file nobody had edited.

- **Construction Mode looked switched on when it was off.** The app never told
  the browser which colour scheme it uses, so Chrome drew native checkboxes in
  light mode — an unticked box was the brightest thing on the panel. Nothing
  was ever wrong with the behaviour, only with what it looked like.

- **Two or more shapes selected together could not be marked as construction.**
  The control appeared only for a single selection, so doing it to several
  shapes at once was reachable only if you already knew the `X` shortcut. A
  mixed selection now shows as such and says how many.

- **The 3D model and image trace dialogs showed millimetres in an inch
  project**, as did the 3D relief time estimate's feed rate.

- **A shape with anything touching a corner could not be cut at all** (#228).
  Chaining walked each connected run of entities greedily, taking the first
  neighbour at every step, which a junction defeats: at a corner with two ways
  on it took one, dead-ended, and threw the whole run away. So a box with a line
  touching a corner, a box with a duplicated edge, and a box with a diagonal
  brace each produced **no closed loops whatever** — no region to seed, no
  profile to cut, and no error to say why. Each segment now asks for the
  smallest ring through it, so all three are found, and a braced box comes back
  as its two halves rather than as nothing. Two more shapes come with it: a
  full-circle arc and an open polyline whose ends meet are both closed
  outlines, both are what a DXF import produces, and the old walk needed two
  entities in a chain so it found neither. This also removed the old walk's
  quadratic cost on unchained geometry: 5000 scattered lines went from 757ms to
  a few tens of ms, and one unclosed 2000-segment chain from 244ms to 7ms.

- **Offsetting a rounded or bevelled rectangle threw its corners away.** The
  copy came back as a plain rectangle with square corners. It now carries each
  corner, and puts it at the distance you actually asked for: a fillet's centre
  does not move, so its radius grows by the offset, while a 45° bevel has to
  grow its setback by `(2 − √2)` times it to stay parallel — growing it by the
  offset instead left the bevel only 0.7 of the way out.

- **A tool that cannot reach into a corner is now reported on mixed shapes.**
  The pre-flight check asked whether the whole shape was of the tight corner
  type, so a shape with one uncuttable cove beside a bevel was skipped
  entirely and posted clean. It checks corner by corner.

- **The in-app help described three Offset features that do not exist** — dual
  offsets, a choice of corner style, and selecting contours before running it.
  Help, README and the status-bar hint now describe the tool that is there.

### Changed

- **An inch project starts with inch-shop numbers.** New Project offered a
  blank of 7.874 × 5.906 × 0.394 in and Add Toolpath a 0.236in cutter at
  39.4 in/min — the millimetre defaults converted, which read as measurements
  of something rather than anything anyone chose. They are now 8 × 6 × ½ in,
  a ¼ in cutter, 40 and 12 in/min, 0.2in clearance and ⅛ in deep. Millimetre
  projects are unchanged, and a size you have typed yourself still converts
  exactly when you switch units rather than snapping to a default.

- **Corner treatments are per corner.** Rounding one corner of a chamfered
  rectangle used to re-type all four, because a shape carried a single corner
  type; it announced itself, but it still meant you could not have a bevel on
  one corner and a round on the next. Each corner now keeps its own, as AutoCAD
  and Fusion allow. In a `.rcam` file the treatment is still written as the
  scalar `cornerType` whenever every shaped corner agrees, and only spelt out
  per corner as `cornerTypes` when they differ — so files written before this
  are unchanged on re-save and still open in an older build.

- **RapidCAM is now rcam, and the app lives at app.rcamhub.com.** The old name
  risked colliding with another company's, so the product, the CLI, the MCP
  server and the wordmark all move to `rcam` — a name the file format has
  quietly used since v1 (`.rcam`). `rcamhub.com` itself is the landing site;
  the editor is one subdomain of it, alongside `editor.rcamhub.com`.

  The `.rcam` schema, the format and AI guides, `llms.txt` and the examples
  index keep their `rcamhub.com` addresses rather than moving under the app.
  A schema `$id` is a permanent identifier, and those documents describe the
  FORMAT, which outlives any one editor's URL.

- **Stored settings are moved to their new names on first load.** Every
  preference lived at an address beginning `rapidcam`, and the autosave cache
  lived in an IndexedDB database of that name. Renaming those without moving
  what is in them does not fail loudly — it just presents a configured machine
  as a brand-new one, with no tool library, no laser recipes, no post-processor
  and no restorable draft. rcam now copies every one of them to its new address,
  including the analytics-consent choice, so a "denied" stays denied rather than
  reverting to being asked again. The copies are copies: the old entries are
  left untouched, so rolling back to a pre-rename build finds its data exactly
  where it left it.

  **This does not carry data across the domain move.** Browser storage is
  partitioned by origin, so a machine profile saved on `rapidcam.app` is not
  visible to `app.rcamhub.com` and no amount of renaming keys reaches it — if
  you configured a machine on the old domain, you will need to set it up again.
  Carrying it across needs a separate one-time handoff served from the old
  origin, which this release does not include.

  The move was also the one chance to tidy addresses that had drifted into four
  different prefixes (`rapidcam_`, `rapidcam-`, `rapidcam:` and `rapidcam.`),
  and they are now uniformly `rcam:`. One key — the stitch dialog's tile
  settings — had escaped the central registry entirely and was only found
  because of this sweep; a test now fails if another one is ever written inline.

### Note for anyone with a share link or a merge driver

Every share link ever copied is a `rapidcam.app` URL. `vercel.json` now
redirects that whole domain to `app.rcamhub.com` with the path intact — and
because a share link carries its design in the URL *fragment*, which the browser
re-applies to a redirect that has no fragment of its own, those links keep
working. This holds only for as long as `rapidcam.app` stays pointed at the app.

The git merge driver is now published as `rcam-merge.mjs`; the old path
redirects, so an existing `git config merge.rcam.driver` line keeps resolving.

"Open in GEditor" now hands off to `editor.rcamhub.com`. GEditor is a separate
project on the same domain, and the handoff checks that origin before posting a
program to it — so this only works once the editor is live there.

## [1.10.0] — 2026-09-08

Every toolpath type now has a worked example. Four join the bundle — a V-carve
inlay, a 3-D relief carved from a height map, a laser score-and-fold tray net,
and a facing pass that skims a rough board before cutting a part from it — which
closes the last gaps in the set and, in the process, turned up two defects nobody
had seen because those toolpaths had never been opened in anger.

The other half of the release is about saying things out loud. An inlay is one
toolpath and two physical boards, and the file only ever describes one of them:
the fit section now states the size and thickness board B has to be, the 3-D
preview names the board it is showing, and Send G-code asks which of the two you
are about to run. Opening a file checks it even when the program is too big to
simulate, rather than reporting nothing and looking clean. A toolpath that
removes no material says so. Trimming says when it took a constraint with it.
And the Insert menu finally says what each generator makes.

### Added

- **The Insert menu says what each generator makes.** It listed bare names —
  Panel…, Clamp…, Kumiko Panel… — so the only way to find out what one produced
  was to open its dialog and read the parameters. Every generator now carries a
  one-line description shown under its name in the menu.

- **Four new bundled examples, covering every toolpath type.** **Inlay Coaster**
  is a V-carve inlay — one toolpath posting the pocket and its matching plug as
  two files, on a word whose "O" has a counter, because keeping a counter as
  standing material on the male board is the case most likely to go wrong.
  **Relief Medallion** is a 3-D relief carved from a height map, which is the
  same path an imported STL takes: roughed with an end mill, then finished with a
  ball nose and a contour pass over the steep wall. **Fold-Up Tray** is a laser
  score/fold job — four scored bend lines at low power, then the net cut through
  at full power. **Surfaced Sign Blank** skims a rough board flat and cuts a part
  from it, which is the workflow facing belongs to. With these, all ten toolpath
  types have an example.

- **An inlay now tells you about its second board.** An inlay is one toolpath and
  two physical boards, and the file only describes one piece of stock. The Inlay
  fit section now states the minimum size and thickness board B has to be, and
  the 3-D preview names the board it is showing — it draws the pocket, because
  the plug is cut from stock the document does not model. Board B has to be
  *larger* than board A, since the plug needs the field around the design cleared
  away, which is the opposite of the offcut most people reach for.

- **Send G-code asks which board of an inlay you are running.** Pocket, plug, or
  both in order. Previously it always started at the pocket, so anyone who had
  already cut board A had to push that program to a live machine again just to
  reach the plug.

- **A toolpath that cuts nothing now says so, where you are looking.** A pocket
  whose area is narrower than the bit posts no motion at all, and the 3-D preview
  — which is deliberately faithful to the program — drew nothing. Nothing is also
  what a broken preview draws, and the only surface that told you which was the
  export dialog, several steps later. Three places now say it: the picked area
  lists "too small for the ⌀6mm bit — cuts nothing" as you choose it, the toolpath
  dialog warns when an inside profile or an entity-bound pocket is swallowed by
  its own cutter, and the 3-D preview names the toolpaths that removed no
  material and why. All three follow the bit, so shrinking it clears the warning
  in front of you. Export is unchanged and still lets you proceed.

### Changed

- **Opening a file now checks it even when the program is too big to simulate.**
  The import check dry-runs the real program and reports the same pre-flight
  findings the export dialog shows — but it used to give up entirely on any file
  with a relief or raster engrave, since those can post over a hundred thousand
  lines, and hand back "no issues" for a job it had not looked at. It now runs
  every check that needs only the document, whatever the file costs, and when the
  program itself is too expensive to generate it says so instead of reporting
  nothing. Reliefs that *are* affordable are simply checked as normal.

### Fixed

- **Trimming now tells you when it removed a constraint or a dimension.** A trim
  replaces the shape with its remaining pieces, so anything that referenced the
  original goes with it — a driving width dimension on a rectangle has nothing
  left to measure once the rectangle is in two parts. That was correct and
  completely silent, which is how a sketch stops being parametric without anyone
  noticing. It now says how many were dropped and why.

- **The pre-flight warning for a plug that cuts through its board now says which
  board.** It advised "use thicker stock" as though an inlay had one, when the
  measurement only ever applies to board B.

- **The 3-D preview's close button is no longer buried under the toolpath scope
  dropdown.** The close ✕, the "preview up to toolpath" select and the
  removed-nothing notice were each pinned to the same corner with the same stack
  order, so whichever arrived last covered the rest — and since the ✕ is part of
  the page and the select is added when the preview opens, the control for
  leaving the preview was the one you could not press. The corner is now a single
  strip that lays its contents out side by side, so they cannot bury each other
  however many there come to be.

- **Switching a pocket to "Flood-fill Regions" now lets you click an area.** The
  toolpath dialog opens with area picking already armed, but each boundary mode
  installs its own canvas handler and switching between them did not rebind it —
  so choosing Flood-fill Regions and then clicking a face did nothing at all,
  until you toggled Pick off and on again.

- **The 3-D preview no longer says it is restoring a graphics context that is
  never coming back.** When a tablet or laptop GPU drops the preview's rendering
  context, the app asks the browser to give it back — but asking is not getting,
  and a driver that has run out of room may never oblige. The message said
  "restoring…" and then said it indefinitely, which told you something untrue and
  hid the one thing you could actually do about it. It now waits a few seconds
  for the restore that was asked for, and if it doesn't arrive, says so and tells
  you to reload the page.

## [1.9.0] — 2026-09-03

RapidCAM learns to cut in three dimensions. An STL dropped on the canvas is
rasterised and milled as a relief — roughed, then finished to a cusp you set
rather than a step-over you guess — and a v-carve inlay posts the pocket and its
plug as two boards from one toolpath. Underneath both sits a smaller change that
makes them possible: a cut can finally start below the stock surface, so a
toolpath can be layered on work an earlier one already did.

Around the machining: designs can be kept in git and merged, with byte-stable
saves and a visual diff of two versions. Patterns preview as you type them and
gained hexagonal lattices, panel confinement and mirrored rows. Rigid blocks
group geometry the solver respects, and now nest. The 3-D preview animates the
job as it cuts. And three pre-flight checks were added for the ways a valid,
clean-posting program still ruins a part.

### Added

- **Simulate the toolpath in the 3-D preview.** A **▶ Simulate** button replays the
  job in the 3-D preview: the cutter moves along the actual posted toolpath while
  the stock is carved away progressively. The reveal replays the rasterizer's own
  ordered cut list — not a second simulation — so the final frame is, by
  construction, the same surface the static preview shows (a test pins that:
  replaying the recorded cuts reproduces the raster). Long straight passes are
  split into short spans so the cut grows continuously instead of popping a whole
  profile side in at once. The cut list is recorded in the preview's worker, so a
  fine relief no longer freezes the UI when you press Simulate. The reveal
  advances at each move's own feed rate (with a fixed time-scale), so a slow
  plunge takes proportionally longer than a fast cut. The cutter is drawn as the
  actual tool — a flat end mill, ball nose, V-bit or drill at its true size, with
  a lit shank — and it swaps shape as the reveal moves between toolpaths of
  different tools (a laser shows a beam dot at the surface instead of a cutter).
  A corner label names the cutter being simulated, so a multi-tool job shows which
  tool is cutting at any moment.

- **Isolate a single toolpath in the 3-D preview.** A scope selector (top-right
  of the 3-D pane) shows the stock up to any chosen toolpath, and **▶ Simulate**
  then replays just that toolpath on top of what the earlier ones already cut —
  so you can watch, say, the profile cut-out without re-watching the lettering
  and chamfer that precede it.

- **Patterns now show you the result while you type.** The Linear and Circular
  dialogs used to report a count — "6 total instances" — and nothing else: you
  committed the copies, then looked. Both now ghost the real geometry on the
  canvas as you change a field, with the dialog docked to the side over an
  undimmed drawing. The preview and the Apply run through the same code, so what
  the ghost draws is what gets written; a preview that could drift from the
  toolpath would be worse than none, because it would be believed.

- **Size a pattern by sweeping the canvas.** "Size on canvas" in the Linear
  Pattern dialog lets you sweep out the area you want filled — the counts follow
  at whatever spacing is set, the ghost grows under the cursor, and a click sets
  it. Click-move-click, the gesture CAD uses to pick an extent, rather than
  typing a number of columns and working out whether it reaches.

- **Spacing can be the gap between copies, and one button makes a pattern
  seamless.** The spacing fields have always meant centre-to-centre, so tiling a
  shape edge to edge meant measuring it and typing its width — and leaving a 5 mm
  gap meant measuring it and adding 5. Linear Pattern now has a **Spacing is**
  choice of *Centre to centre* or *Gap between copies*, and a **Match item size**
  button that sets the fields so copies sit edge to edge with no gap and no
  overlap. A gap is measured against the motif at build time rather than
  converted when you type it, so a seamless tiling stays seamless after you
  resize the shape it repeats.

- **Mirror alternate columns or rows.** Two checkboxes on the Linear Pattern
  dialog reflect every other copy, so a single drawn motif tiles into a chevron
  instead of a repeat. Each copy is reflected about its own cell centre, so it
  stays in the cell the grid gave it however much narrower than the pitch it is.
  Text follows the AutoCAD MIRRTEXT=0 convention: the footprint moves, the
  lettering stays readable.

- **Hexagonal patterns.** A third kind, next to Linear and Circular: the 60°
  staggered lattice a perforated sheet is specified with, where every placement
  has six equidistant neighbours. You give the centre-to-centre pitch and which
  axis staggers; the across-stagger spacing is derived (pitch × √3⁄2) rather than
  typed, because a separately entered value could describe a lattice that is not
  hexagonal at all.

- **Confine a pattern to a panel.** Select a closed shape around your motif and
  the Linear and Hexagonal dialogs offer to fill just that shape: copies that do
  not fit wholly inside it are not generated. Whole copies are dropped rather
  than trimmed — a decorative panel wants whole motifs at its edge, and it keeps
  every copy a true duplicate of the original, so toolpaths still follow the
  pattern and edits still find the same copies. Move or resize the panel and the
  pattern re-fills to match. The option is off unless you tick it, so selecting a
  surrounding rectangle still patterns both, as it always did. If the shape is
  later deleted, the pattern stops regenerating and says so rather than quietly
  reverting to unbounded and generating the copies the panel was holding back.

- **Editing a pattern previews the new layout in place of the old copies.**
  Re-opening a pattern dialog used to draw the ghost on top of the copies already
  in the drawing, so winding a count from 3 down to 2 changed the canvas by
  exactly nothing — the copy you had just removed was still sitting there
  underneath. The copies a re-apply will replace are now hidden while the dialog
  is open, the way Fusion's pattern edit and AutoCAD's ARRAYEDIT behave. Nothing
  is committed until Apply, and Cancel puts the drawing back exactly.

- **An imported model now arrives with the toolpath that cuts it out.** Ticking
  "Trace the perimeter" at STL import used to leave you an outline and a sentence
  telling you to go and add a Profile (outside) toolpath yourself. It now adds
  one — through the stock, outside the traced silhouette, with hold-down tabs
  sized against the cutter — which is the same operation, built by the same code,
  that a generator would have suggested. The Trace Outline dialog gains the same
  option for any image: ticked by default for an imported model, and withdrawn in
  "All Contours" mode, where cutting every hole to the outside would part off each
  island rather than the part.

- **Embedded thumbnails in exported G-code.** Every `.nc` now begins with a
  PrusaSlicer-compatible `; thumbnail begin … end` PNG preview (16×16 and
  256×256), so exported files show a part preview in Windows Explorer
  (PowerToys / slicer shell handler), macOS Finder (Quick Look) and Linux file
  managers. Toggle it in Machine Settings.

- **Tool library tracks each tool's native unit (metric or imperial).** Every
  tool now carries a `unit` (`"mm"` or `"in"`), so a `1/4"` end mill and a
  `3mm` ball nose can sit side by side and each still reads in its own unit.
  The Tool Library Manager gains a per-tool **Metric/Imperial** selector
  (switching converts the shown numbers — a 6.35 mm bit is a 0.25" bit, never
  re-interpreted), the list and diagram label imperial cutters as fractions
  (`1/4"`), and the Add/Edit Toolpath dialog now shows a loaded tool's fields
  in its native unit with an **mm/in indicator** beside the Tool heading.
  Values stay stored in millimetres regardless, so G-code and the solver are
  unchanged; the `.rcam` tool schema documents the new optional `unit` field.

- **Nested blocks, and Edit Block is now a real mode.** A block can contain
  other blocks — a fixture block holding a hole-pattern block — the way AutoCAD,
  Fusion and SolidWorks all allow. **Double-click** a block to step inside it,
  again to step into a nested child; the status bar shows the trail
  ("Editing Fixture › Holes"), everything outside the block dims, and **Escape**
  steps back out one level at a time. Geometry drawn while you are inside joins
  the block, and **Make Block** inside one nests the selection as a child.
  **Explode Block** now goes down one level, revealing a nested block rather
  than flattening it. The whole tree is one rigid body in the solver, so a
  nested block adds no degrees of freedom of its own, and the design tree shows
  child blocks inside their parent. The `.rcam` format gains
  `group.parentGroupId` and `blockDefinition.children`; older files are
  unaffected. A file whose blocks overlap or form a cycle — which the JSON
  schema cannot express, and which an assistant asked for a nested block will
  happily write — is now reported by the importer and repaired on open instead
  of silently solving with degrees of freedom that do not exist.

- **Rigid blocks — solver-aware grouping.** "Make Block" (Ctrl+G) freezes a
  selection into a rigid block whose members collapse to one 3-DOF transform, so
  a many-member sketch solves in O(#blocks) instead of O(n²). **Edit Block**
  (Ctrl+E) temporarily unfreezes a block to change its members, **Remove from
  Block** extracts one member, and **Explode Block** (Ctrl+Shift+G) dissolves it
  back to plain geometry. Blocks are reusable: **Save Block to Library** /
  **Insert Block…** (with a uniform insert-time scale), and a block inserted as
  a **linked instance** shares one definition that updates every instance when
  you edit any of them. A block is dimensionable as a whole — its origin,
  bounding-box corners and edge midpoints are snap/dimension points. A
  cross-boundary dimension drives the block's transform, while bbox-anchored
  dimensions are reference-only. Saved blocks and linked definitions can be
  renamed.

- **The import preview now shows where an undercut gets filled in.** A height map
  only records the surface facing the tool, so the air under an overhang is
  carved solid — the feature that defines the part, silently gone. There was a
  warning for this, but it reported one percentage for the whole model, and one
  percentage cannot answer the question people actually have. A sphere and a
  pillar carrying an overhanging cap both read ~20%: the sphere's is diffuse and
  inherent, and no 3-axis pass could ever have done better, while the pillar's is
  one sharp region losing 10 mm. The preview now tints the filled region in red,
  in proportion to how deep the fill is, so the two look as different as they
  are, and the warning names the worst depth rather than only the percentage.
  This also covers what the warning cannot: a 1 mm overhang reads 8.7%, below the
  threshold, and colours in regardless.

- **The version-control guide is findable.** It was published and correct and
  nothing linked to it, which for a page you can only reach by already knowing
  its URL is much the same as not having written it. It is now a Help topic
  (**Help → User Documentation**, or F1 — search "git"), a README section beside
  the file-format contract, an entry in `llms.txt` so assistants reading the
  index find it too, part of `llms-full.txt`, and the `rapidcam merge --help`
  text now leads with the standalone driver rather than the `tsx` invocation
  that needs a checkout.

  The install command appears in four of those places, which is four copies of
  one fact: two tests now check the file name and URL against
  `scripts/build-merge-driver.ts`, the thing that actually decides it, so
  renaming the artifact reddens instead of quietly handing out a 404. An e2e
  drives the Help dialog, because a DOM test has no layout engine and reports a
  topic pushed off the end of a sidebar as perfectly visible.

- **The merge driver installs without a checkout of this repo.** It was
  documented as `npx tsx /path/to/rapidcam/cli/rapidcam.ts merge`, which works
  for anyone with the source and nobody else — and RapidCAM is a web app, so
  that is close to nobody. `rapidcam-merge.mjs` is now built alongside the app
  and published next to the schema and the format guide: one dependency-free
  file, ~15 kB, that plain `node` runs. Download it, point `git config
  merge.rcam.driver` at it, done.

  It is deliberately the smaller tier. The deep checks — dangling references,
  whether the constraint system still solves, whether the toolpaths still cut —
  need the document model, the solver, the CAM stack and the bundled font
  outlines, and without the fonts a design dimensioned to the width of a word
  measures a *different* width, so those checks would report confidently wrong
  numbers. `rapidcam merge` still runs them for anyone who has the repo.

- **`validate` catches a formula naming something that is not there.** A
  dimension driven by `pcd / 2` where no `pcd` exists does not fail loudly: the
  evaluator gets nothing back and leaves the dimension at whatever value it last
  held, so the design opens, cuts, and has quietly stopped being parametric.
  Renaming a variable in the app rewrites its users, so this is about a file
  that *arrives* holding a broken reference — hand-authored, written by an
  assistant, or merged, where one branch renames a variable and updates its own
  formulas while the other adds a formula using the old name and neither side is
  wrong on its own. Dimension, binding, operation and feature formulas are all
  checked, against the same variable map the evaluator uses.

- **Designs can be kept in git, and merged.** `rapidcam merge <base> <ours>
  <theirs>` is a three-way merge for `.rcam` files, installable as a git merge
  driver (`docs/version-control.md` has the two commands). Git merges by line,
  and a design is not lines: two people each adding a shape both append to the
  end of `entities`, write to the same lines, and conflict every time — on edits
  with nothing to do with each other. This merges by identity instead, keyed by
  the ids that are now globally unique, and disagrees only where the two sides
  set the same field to different values. It goes down to the field, not just
  the object, so two people moving different corners of one rectangle is not a
  conflict — git's text merge handles that case, and a driver that replaces it
  must not lose to it.

  On a conflict it still writes a complete, loadable design with your side kept,
  and exits non-zero so git marks the file unmerged: a `.rcam` full of conflict
  markers would not parse, so there would be nothing to open. It then runs the
  same checks as `validate` on the result, because merging cleanly and still
  making sense are different questions — a dimension you added can reference a
  circle the other side deleted, and neither edit touches the other's object.

  It also reports a shape that has fallen out of the job. A toolpath's geometry,
  a block's members and a pattern's instances are merged as whole lists, so when
  both sides change one, yours wins and theirs' additions come loose — while the
  shapes, having unique ids, are kept. The list conflict alone says only
  "entityIds changed on both sides"; the expensive half is that a shape the
  other branch added to a toolpath is still drawn and no longer **cut**, that
  one added to a block stops moving with it, and that two people regenerating
  one pattern keep both sets of instances. Ungrouping something on purpose is
  not reported — coming loose is what was asked for.

- **Explode turns text into curves.** Selecting a text and exploding it now
  gives you its glyph outlines as editable polylines — the "convert text to
  curves" step every drawing program has, and which Fusion likewise puts on
  Explode. It is how you reshape a letterform, weld overlapping script, or keep
  a design cuttable when you no longer have the font. The outlines are the same
  ones the cutter already used, so what you get is exactly what would have been
  machined, counters and all.

- **Save a material preset straight from a toolpath.** A laser toolpath card now
  has a bookmark button that stores its power, speed and passes as a reusable
  recipe. This closes the Material Test loop: running one engraves a grid whose
  squares are labelled with their own settings, and each square *is* a toolpath
  named to match its label (`P80% F300`) — so you burn the grid, look at the
  board, find the square that worked, and save the card with that name. The last
  step used to be reading the numbers off the board and typing them in again.

  It records what the beam **actually ran**: a toolpath on a layer with its own
  power and speed is saved with the layer's numbers, not the ones sitting unused
  on the operation.

- **Fillet and chamfer reach two lines that don't meet yet.** They used to
  require a corner that already existed — two endpoints sitting on top of each
  other — so a pair of lines that nearly met, or that ran slightly past each
  other, could not be filleted at all. Hover where they *would* cross and the
  corner is offered: the legs grow or get trimmed back to the tangent points,
  whichever is needed.

  **Radius 0 closes the corner outright**, which is AutoCAD's way of joining two
  lines and how a great many corners get made. The two ends meet and are pinned
  together with a coincidence, so the join survives being dragged — two lines
  that merely touch come apart the moment either one moves.

  It offers the corner you can see, not one two metres away: the cursor has to
  be on the crossing, and each line's near end has to be within a quarter of
  that line's own length of it. Two long lines crossing at their middles are
  left alone — which side of each to keep is genuinely ambiguous from one cursor
  position, which is why AutoCAD asks you to pick each line separately.

- **Select Other: reach the object underneath.** Where a line crosses a circle,
  a click always took the topmost and repeat clicks never stepped past it, so
  the one underneath could not be selected there and nothing on the canvas said
  so. Rest the cursor on overlapping geometry and a small list of everything
  under it appears; hovering a row highlights that object on the canvas, and
  clicking picks it. Modelled on Fusion's picker rather than AutoCAD's
  Shift+Space, because a hidden chord nobody discovers is barely better than no
  cycling at all — and this is exactly the moment someone is stuck.

  It waits for the cursor to come to rest, so it never flickers up while you are
  travelling across a busy sketch, it never appears where there is only one
  thing to pick, and only the Select tool offers it — every other tool is
  mid-gesture. A plain click is unchanged: it still takes the topmost.

- **Fullscreen mode toggle.** Added a fullscreen button (`⛶`) to the top header
  bar to toggle the browser into fullscreen mode.

- **Responsive 2-column tool palette on compact viewports.** On browser windows
  under 850px height, the left drawing tool palette automatically reorganises
  into an even 2-column CSS Grid. Tools are grouped into balanced pairs
  (Design Tree toggle + Select, 2D shape tools, Text + Dimension, Measure +
  Offset), ensuring large, comfortable hit targets without vertical scrolling or
  squeezing glyph sizes.

- **A Kumiko pattern picker, and Mitsu-kude.** The generator is now *Kumiko
  Panel* with a **Pattern** dropdown: **Asanoha**, and **Mitsu-kude** (三つ組手) —
  the bare triangular jigumi, a finished pattern in its own right rather than a
  half-built asanoha.

  A pattern is now declared as a lattice plus a cell-division rule rather than a
  routine of its own, so the quantities that decide tool fit, panel density and
  hub size are derived per pattern instead of being asanoha's numbers reused.
  Panels saved before this keep their pattern, their entity ids and their
  toolpath links.

- **Built-in parametric keywords for formulas.** Expressions now resolve a set
  of built-in keywords evaluated live from the document, alongside user
  variables: `stock`/`stock_width`/`stock_height` (the material),
  `sheet_width`/`sheet_height` (the work area), `origin_x`/`origin_y`/
  `origin_z` (the WCS datum), `pi`/`e`, and — on a rotary job —
  `stock_diameter`/`stock_length`/`stock_circumference`/`stock_wall`. A serial
  counter (`counter`/`serial`/`seq`, editable in Settings under Job with a `+1`
  button and persisted as a top-level `.rcam` `counter` field) stamps a part
  number or drives spacing per job. A user variable of the same name overrides
  a built-in.

- **Kumiko asanoha panel generator.** *Insert → Kumiko Panel (Asanoha)* builds
  the traditional hemp-leaf lattice as geometry you can actually cut: a
  triangular jigumi with three *ha* (leaves) running from each triangle's centre
  to its corners — the triakis triangular tiling, where twelve faces meet at
  every lattice vertex.

  Every face is emitted as a closed opening inset by half the bar width, so
  `Bar width` is load-bearing geometry rather than a hint: cut the openings as
  through inside-profiles and the wood left standing *is* the lattice, from a
  single board. Openings are keyed by lattice coordinate, so a cell keeps its
  id — and any CAM op or dimension on it — across a pitch change.

  The suggested cutter is sized from a whole interior opening rather than the
  tightest cell on the panel, because the border clip always leaves scraps and
  one of those would otherwise drag every opening down to a sub-millimetre bit.
  Scraps too narrow for that cutter are left as solid wood and reported, which
  is what a real kumiko border looks like anyway.

- **Import an STL and carve it: 3-D relief milling.** A mesh dropped into
  RapidCAM is rasterised to a height field and cut as a relief — a roughing pass
  that clears the bulk in steps, then a finishing pass that follows the surface.
  The finish is sized by the *cusp* it leaves rather than by a step-over guess,
  so the number you set is the surface you get, and the steep walls a raster
  finish smears are picked up by a separate contour pass. Roughing and finishing
  share one stock model, so the finish only cuts where material is actually
  left, and a rest pass credits only what the previous cutter could reach. An
  STL that is not relief-shaped — a solid that would simply become a rectangular
  plinth — is flagged before you cut it.

- **V-carve inlay: one toolpath, two boards.** A V-carve inlay is a V-pocket in
  board A and the same design in board B with the field cleared away, so it
  stands proud on V-shaped flanks to be sawn off and glued into the pocket.
  Setting that up by hand means mirroring the design, working out a glue gap and
  keeping two programs in step. It is now one operation that posts both boards as
  two files in a zip. The plug is mirrored for you — unmirrored it is the
  wrong-handed part and will not seat — and the glue gap is a single number that
  falls out of the V-bit's own geometry rather than being guessed.

- **A cut can start below the stock surface.** Every operation used to measure Z
  from the top of the stock, so there was no way to machine into material a
  previous toolpath had already removed: v-carved text on a 3mm pocket floor
  produced a valid program whose every move sat in air. **Start depth** is
  absolute, measured down from the stock top exactly as Depth is, so the
  operation removes the slab between the two — the Carbide Create and Fusion
  convention. A **↓ pocket floor** button fills in the floor an earlier toolpath
  left and names where the number came from, and pre-flight catches a start
  that is too shallow (cutting air) or too deep (plunging into solid stock).

- **Type an exact size instead of clicking it — Type to Draw.** Every drawing
  tool now takes typed dimensions as you draw: length and angle for a line,
  width and height for a rectangle, a radius for a circle. Polyline takes them
  per segment and re-arms after each vertex, so a whole exact profile is typed
  without a single measured click. Enter on empty fields finishes the shape and
  Backspace on empty fields steps back a vertex, so the keyboard never traps you.

- **Tool numbers live in the tool library.** Each tool carries its own T-number,
  which seeds the toolpath that loads it, so a program calls the cutter you
  actually meant. Pre-flight compares the *resolved* cutter rather than the
  fallback fields a file may leave stale — two different tools sharing one
  T-number is caught even when their inline diameters happen to match, and two
  library tools of identical geometry are treated as the different physical
  tools they are.

- **Tapered ball-nose cutters are a real tool type.** They used to be entered as
  an end mill with a note. They now carry their taper and tip diameter, so reach,
  cusp and the 3-D preview all reflect the cutter actually in the spindle.

- **A warning when an outside profile would cut through the part beside it.** An
  outside profile cuts with the tool *beside* the part, so it destroys material a
  full tool diameter past the line you drew. Nest two parts closer than that and
  cutting the first machines the edge off the second — both toolpaths valid, the
  program posting clean, the preview looking right, and the loss visible only on
  the finished parts. Pre-flight now measures the swept band from the same
  geometry the emitter cuts, names the clearance the neighbour needs against the
  clearance it has, and highlights both shapes on the canvas.

### Changed

- **A dimension can start anywhere on an object, not only at its midpoint.**
  Clicking a line or a rectangle's side used to commit on the spot to
  dimensioning that whole edge's *length*, so the only way to start a dimension
  **from** it was to hit one of its point hotspots — its ends, its corners, or
  its midpoint. The midpoint is the one anybody aims for, so every line-to-line
  dimension started at the same point: place three of them and all three stacked
  on top of each other, with no way to pull them apart, because moving a
  dimension slides its shaft and never its anchor.

  Now a click on any object's body is a point **on that object, where you
  clicked** — AutoCAD's "nearest" object snap. It works the same everywhere: a
  line, any side of a rectangle, image or the stock, any segment of a polyline,
  anywhere on a circle or arc's rim, and anywhere along a Bézier curve (whose
  only named points were its four control handles, two of which are not even on
  the curve). Click one object anywhere, click the second anywhere, place.

  An edge's own length is still one gesture: **click that edge, then click it
  again.** It is measured between the edge's real end points, so it drives them
  as before.

  Dragging a horizontal or vertical dimension now also slides its edge anchors
  along their edges — but only along the axis the dimension does not measure, so
  dragging an annotation can never change what it reports. Anchors on real
  points (a line's ends, a rectangle's corners, a circle's centre) stay welded
  to them, and a midpoint anchor is still written the old way, so existing files
  load unchanged.

- **Each pair of dimension picks now resolves the way Fusion, SolidWorks and
  AutoCAD resolve it.**

  | You pick | You get |
  | --- | --- |
  | two points | distance, Δx or Δy — chosen by which way you drag |
  | a point and an edge | the **perpendicular distance** to that edge |
  | two parallel edges | the gap between them, sitting where you clicked |
  | two crossing edges | the **angle** between them |
  | one edge, then open space | that edge's own length (**Tab** for a line's angle from horizontal) |
  | a circle | its **diameter** (**Tab** for radius) |
  | an arc | its radius (**Tab** for diameter, then arc length) |

  A **full circle now defaults to its diameter**, as it does in Fusion and
  SolidWorks — and it is the number a machinist wants for a hole. An arc still
  defaults to its radius, also as both do.

  **Selecting a circle is no longer a dead end.** It used to commit the tool to
  a radius on the spot, with Escape the only way out, so a circle could not be
  one end of a distance unless you hit its exact centre hotspot. A second pick
  now measures from that circle's centre — the same hole that made every line
  dimension start at a midpoint, left behind for circles.

  **The dimension you are about to place is previewed**, with its live value,
  from the moment you pick the first thing — the way Fusion and SolidWorks do
  it. Until now the tool drew a bare rubber-band line, so nothing told you that
  clicking open space finishes the dimension, or what the number would be.

  A point and a line is a new **point-to-line** dimension, drawn as one straight
  run from the point to its foot on the line. It replaces two wrong answers.
  Asked for Δx against a horizontal line, the old dimension reported the
  sideways gap to *wherever along the line* the click landed — not a property of
  the geometry at all: click the same line 10 mm further along and it reads
  10 mm more with nothing having moved, and as a driving dimension it would then
  move the part to satisfy it. Asked for an aligned distance against a diagonal
  line, it drew as three segments — a witness line off the point, a shaft
  offset sideways, a witness line back — which read as a kinked line rather
  than a measurement.

  Two crossing edges likewise had no honest distance between them (that needs a
  corner); they have an angle, and now report it.

  **Shift-click to re-target a dimension onto a second edge is gone**, and no
  longer needed: it existed only because the first click consumed both of a
  dimension's ends at once. Both operands are now picked before you place.

- **Dimensions are drawn to a drafting standard.** Witness lines now start a
  small gap off the geometry (AutoCAD's DIMEXO) and run a little past the
  dimension line (DIMEXE), so the annotation and the part read as separate
  things. When a span is too narrow to hold its arrowheads they flip to the
  OUTSIDE pointing in, with the dimension line growing a stub to carry them —
  previously the two heads met in the middle and a small dimension rendered as
  a solid blob with no visible span.

- **Keychain Tag example dynamically grows with text.** The bundled example is
  now fully parametric with dual driving horizontal margins ($11.35\text{ mm}$
  between hole and text, and $11.35\text{ mm}$ between text and outer edge) and
  vertical center alignment. Modifying the text string or changing its font size
  automatically expands the outer tag rectangle while keeping the name
  centered.

- **The Text tool places first, then edits.** It no longer asks you to fill in a
  dialog and then click the canvas to "stamp" the result. Now the first canvas
  click sets where the text goes, the Place Text dialog docks to the side, and
  the glyph outlines preview live on the canvas as you type and change the font,
  height or angle — the Fusion / SolidWorks / LightBurn flow. Clicking the
  canvas again while the dialog is open moves the anchor; Place commits, and
  Cancel or Escape drops it.

- **The Kumiko panel now reports what it costs to cut.** Its only guard was a
  ceiling on how many openings a document can hold, which says nothing about
  whether the result is machinable: 800 openings sits comfortably under that
  cap and is still 12.6 m of through-profiling on a ⌀1.2 mm bit.

  The summary note now carries the profile length the machine actually has to
  run, and a cutter under ⌀2 mm over that distance gets called out as a
  broken-tool risk — with the fix, which is counter-intuitive: *thinning* the
  bars widens the openings and lets a bigger cutter in. Reported rather than
  refused, because how long a job may run is the operator's call.

- **The v-carve depth field is now called "Flat depth", and says what it does.**
  A v-carve reads that number as a *floor* the carve bottoms out on, with 0
  meaning no floor at all — the opposite of what the same field means for every
  other toolpath type. It was labelled "Depth (mm)" and explained nowhere, while
  the default arrived already floored at 3mm. The in-app help was worse than
  silent: it described enabling a "Flat Depth" control and a flat-endmill
  clearing pass, neither of which has ever existed. The field is now named for
  what it is, the help describes the cut that actually happens, and the value
  that turns the floor off appears in the UI.

### Removed

- **Rectangular Array and Circular Array, in favour of the pattern dialogs.**
  They did the same job and did it worse: an array dropped loose copies into the
  drawing, where a pattern's copies stay linked to the original. Change the
  source and a pattern follows it; assign a toolpath to one copy and CAM cuts
  every copy; re-open the dialog and the numbers are still there to edit. An
  array gave you none of that, and nothing in the menu said so — the two sat
  side by side looking like a choice.

  Use **Linear Pattern** in place of Rectangular Array, and **Circular Pattern**
  in place of Circular Array. Both cover everything the arrays did — Circular
  Pattern also does partial arcs rather than only full circles — and add a live
  preview, variables in every field, mirroring, and a gap you can set directly.
  Copies already made by an array are ordinary geometry and are untouched.

### Fixed

- **A dimension's reference to its entity is now checked.** `constraints` and
  `dimensions` both carry an `entities` array, and only the constraints one was
  scanned. A diameter or radius dimension names its target there and nowhere
  else, so deleting the circle left a dangling reference that validate reported
  as clean. Both are now scanned by one function rather than two copies.

- **A saved file is now stable byte-for-byte, so version control can see what
  actually changed.** Opening a design and saving it back rewrote lines nobody
  had edited: the serial `counter` was written even at its default of 1, which
  the format says to omit, and the bundled examples were stored with a key order
  the app itself does not write. Every one of those lines is a merge conflict
  waiting to happen on a change that never occurred. `counter` is now omitted at
  its default, the examples are stored as the app writes them, and both
  properties are pinned by tests over every example — a load/save round-trip is
  byte-identical, and so is a second pass over the result.

- **`validate` now catches a design whose geometry disagrees with its own
  dimensions.** The solver check asked only whether the constraints converged. A
  file whose stored geometry sits away from where its driving dimensions put it
  converges perfectly well — the solver simply moves it on the way — so such a
  file was reported OK, and then jumped the moment it was opened and touched.
  What you saved was not what would be cut. Drift over 0.01 mm is now a warning
  naming the distance. It found one, and it is fixed: `keychain-tag.rcam`
  dimensions the tag to the ink width of the word "NAME" and had been authored
  against a width Roboto does not render, so opening it moved the text 2.5 mm.
  Its geometry is now stored solved and rounded to 0.1 micron — rounded because
  saving raw solver output would replace clean integers with 17-digit floats and
  nudge a point off the coordinates its `fixedPoint` constraint pins it to.

- **Ids in a saved file are now globally unique, so two copies of a design can
  be merged.** Every id a `.rcam` persists — entities, constraints, dimensions,
  variables, bindings, patterns, operations, layers, groups, features, block
  definitions, and a polyline's minted vertex ids — came from a per-document
  counter. Counters are unique inside one document and collide the moment two
  meet: two people editing copies of one design both mint `ent8` for different
  shapes, and combining the files fuses them into one — silently wrong geometry
  rather than a conflict anyone can see. The same fault sat one level down,
  where chamfering different corners of one polyline on each side minted `"4"`
  twice and left every `v4` reference ambiguous. Minted ids now carry a
  timestamp and a random suffix, the form the block library already used for the
  ids that escape into it. Ids already in a file are untouched and still load,
  as does any id you author by hand; a polyline's original vertices keep their
  index-string ids, which are the same on both sides because they are the same
  physical vertex. The three prefixes that all fed `groups` (`grp`, `group`,
  `blk`, across ten call sites) are now one.

- **Flipping a selection now moves points with it.** Mirror and Flip walked every
  entity type except a bare point, and had no fallback — so a point sat perfectly
  still while the geometry around it mirrored. A point is a drill centre, which
  makes this a hole on the wrong side of the part: the drawing looks right, and
  it stays looking right until it is cut.

- **Tall imported models no longer carve in visible steps.** A relief's cut depth
  was rounded to 1/255 of the carve — one byte of a photograph. That is the right
  ladder for a picture and a length error on a height map: on a 25 mm model it is
  a 98 µm step, roughly twenty times the cusp the finish pass is being held to.
  The tool-footprint correction then doubles it rather than averaging it away,
  because it takes the deepest point under the whole cutter. Measured against the
  same model carried at full precision, the cut was landing **74 µm RMS (177 µm
  at worst)** from the surface it should have had. The depth step is now sized to
  the cusp the pass already leaves — derived from the tool and the stepover, so a
  shallow relief pays nothing for it — which brings that to **10 µm**, for about
  1.2× the Z moves. Photographs keep the byte ladder, which is the correct one
  for tones. (`scripts/relief-depth-precision.ts` is the measurement.)

- **Picking an enclosed area inside text — the counter of an "o", the hole in an
  "e" — now cuts it.** Every contour of a text object carried the same id, so a
  picked region could not tell one letter's counter from another's. Resolving it
  matched all of them at once and cancelled them out, which is why the highlight
  under the cursor looked right and the toolpath then came out empty. Flood-fill
  region picking on text was affected as a whole, letter bodies included; for a
  single glyph it could also resolve to the wrong face, so picking the stroke of
  an "O" cleared its counter instead. (Pocketing a whole text object by selecting
  it was never affected.)

  Each contour is now named by its own geometry rather than its position in the
  list, so a picked region survives moving, rotating or resizing the text and
  editing a later character, and a change earlier in the string drops the region
  with a note in the G-code instead of quietly moving the cut to another letter.

- **The 3-D preview no longer shows pockets being cut that the program skips.**
  A pocket too narrow for the cutter is refused with a `; NOTE:` in the G-code,
  but the preview still swept the walls and the island edges, carving material —
  on 40 mm text with a 6 mm cutter it showed the letters hollowed out while the
  program cut nothing at all, and it cut into islands the program leaves
  standing. The preview now clears only where the cutter can actually go, so it
  shows nothing when nothing will be cut.

- **The View menu offered "F" for Fit View, which selects the Fillet tool.** The
  shortcut hint is gone; Fit View is still on the menu and the right-click canvas
  menu. The in-app help had this right already.

- **Importing an SVG that doesn't state its size now asks how big it is.** A
  file with a viewBox but no width or height — what every modern exporter
  writes — says nothing about physical size, and RapidCAM quietly assumed one
  unit was one millimetre. The same drawing lands at 100 mm or 26.5 mm depending
  on whether the root carries `width="100px"`, an attribute nobody reads, and
  the difference was announced only to the browser console. DXF import has
  stopped to ask this for a while; SVG now uses the same dialog, showing what
  each reading measures and recommending the one that fits your machine.
- **A pattern with zero spacing is refused instead of stacking every copy on
  the original.** Three copies at zero spacing landed on exactly the same spot:
  the drawing looked unchanged, because three circles drawn on top of each other
  read as one, while the toolpath cut that contour three times — three plunges
  into the same hole. There is no reason to want it and nothing downstream
  catches it, so the dialog now says what would happen.
- **Winding an existing pattern back to a single copy works.** The dialog
  returned early on a 1x1 count and said nothing, so Re-apply looked like a dead
  button — even though the pattern engine collapses a pattern correctly on its
  own. Creating a new 1x1 pattern now explains that a pattern needs more than
  one copy, rather than appearing to do nothing.
- **An invalid entry in a pattern dialog no longer throws away the form.** Every
  validation message fired as the dialog closed, so being told the count was
  invalid also cost you the three fields you had filled in correctly.

- **Deleting a layer no longer deletes the origin or leaves broken references.**
  The delete button did its own bookkeeping instead of going through the
  document, and got three things wrong at once. Every drawing carries a hidden
  origin point on the default layer, so deleting that layer took the datum with
  it — the sketch lost its anchor and the origin marker disappeared. Constraints,
  dimensions and toolpaths were left pointing at geometry that no longer existed,
  including the very toolpaths the confirmation had just warned about; a
  dimension in that state draws nothing at all yet stays in the saved file. And
  the confirmation counted the hidden origin as one of your objects, so it said
  "contains 2 objects" for a layer holding one.

- **Explode and Join say why nothing happened.** Both used to run, leave the
  drawing untouched and stay silent, which is indistinguishable from being
  broken — the same defect already fixed in fillet, chamfer and extend. Explode
  now names geometry that has no parts to break into; Join distinguishes "those
  ends don't meet" from "nothing here can be chained", because those need
  different fixes. Exploding text with its font missing says so rather than
  doing nothing.
- **The Explode shortcut in Help was wrong.** It was documented as Ctrl+Shift+E
  in two places; the app binds Ctrl+Shift+J, and nothing at all binds E with
  modifiers. The help's shortcut guards only checked single letters, so every
  modifier chord it named went unchecked — they are checked now.

- **A shape with a missing coordinate no longer loads silently at the origin.**
  JSON has no NaN, so a `null` where a number belongs became `0` — the extent
  came out perfectly finite, every check that inspects the numbers was blind to
  it, and the shape appeared at the origin as though that were where it lived.
  Geometry drawn in the wrong place gets *cut* in the wrong place, which made
  this worse than not loading at all. Such shapes are now left out and counted
  in the load warning alongside the ones this version can't read.

- **A relief can now be finished with a flat end mill, which cuts vertical walls
  square.** A ball-nose is a hemisphere and cannot reach an inside corner tighter
  than its own radius, so it leaves a fillet of that radius at the foot of every
  wall however fine the sampling — a ⌀3 leaves 1.5 mm. A flat end mill cuts the
  corner properly, and the steep contour pass is where it belongs, because a
  constant-Z contour is a profile cut. It was previously refused outright.

  The refusal was not baseless: on the raster alone a flat tool has no flank to
  follow a curve with, and the program ends up travelling the floor straight
  across the part. So the condition is the **pass**, not the bit — a flat end
  mill is admitted once "steep pass" is on, and the message when it is off now
  says so instead of just declining. Measured on a 20 mm box
  (`scripts/vertical-wall-probe.ts`): with the steep pass on, a flat end mill and
  a ball-nose both put 10,019 moves across 43 constant-Z levels on the wall; with
  it off, neither puts any.

  The Add Toolpath dialog held a third copy of the same tool list and snapped the
  selection back to a ball-nose, so the bit was unreachable however the emitter
  was taught to accept it; picking it now sticks while the contours are on, and
  turning them off takes the tool back with them rather than leaving a job the
  emitter would skip. The emitter and the 3-D preview screened on two more
  hand-written tool lists that agreed only by inspection. Both now read one predicate, with a test sweeping
  every tool type against both steep-pass settings that fails if they ever part
  company. The wall claim itself is a test rather than a comment, and reads the
  program through a shared modal G-code parser: a constant-Z contour sets Z once
  and then emits `G1 X Y`, so a reader demanding X, Y and Z on one line reports a
  fully machined wall as untouched — which is how this was got wrong twice.

- **The relief blurb and the STL import toast no longer say the finish must be a
  ball-nose.** Both were written before a flat end mill could finish a relief at
  all, and both still told the user the one thing that had just stopped being
  true.

- **A file this version can't fully read now loses only the parts it can't
  read — never the whole document.** `File → Open` doesn't validate against the
  schema, so a hand-written or AI-authored `.rcam` with a typo, or one from a
  newer RapidCAM, is taken at its word. Three ways that went wrong:

  - an **unknown constraint type** made the solver throw outright — one bad word
    in a file and nothing in the document would solve at all;
  - an **unknown entity type** left a hole in the geometry list that crashed the
    open;
  - **geometry that isn't a number** (a coordinate that's text, or missing) put
    a NaN through the solver, so the sketch stopped converging and the status bar
    blamed a conflict in geometry that was perfectly fine.

  Each is now skipped, and RapidCAM says on load which kinds it couldn't read,
  so the file gets the blame instead of the app. A `null` coordinate is a known
  exception — JSON has no NaN, so it reads as zero and the geometry lands
  silently in the wrong place; catching that needs validation on open.

- **Snap markers now use AutoCAD's shapes.** A **diamond** means *quadrant* to
  anyone who has used a CAD tool — RapidCAM was drawing a diamond for "a point
  somewhere along this line", and drawing the actual quadrant as a **square**,
  which is the endpoint marker. So reaching for the top of a circle showed a
  marker that read as "the quadrant" and gave a point on the rim near it. The
  quadrant is a diamond, "nearest / along this line" is an hourglass, and the
  square is reserved for the two kinds that really are an endpoint. The mapping
  now lives in one table the renderer switches on, so the convention is stated
  once instead of being spread through a drawing routine.

- **A typed radius of 0 squares the corner again.** AutoCAD's canonical use of
  FILLET — radius 0 removes the round — did nothing here: the field rejected any
  value at or below zero before anything looked at the corner, so you typed 0,
  pressed Enter, and the prompt just sat there. Typing 0 (or a chamfer distance
  of 0) on a rectangle or polyline corner now clears it. Between two loose lines
  it says why it cannot: that fillet was surgery, so the arc is its own entity
  and there is no stored value to clear. Dragging back to zero is still silent —
  that is a gesture that went nowhere, not a request.

- **Fillet, chamfer and extend now say why they refused.** A fillet or chamfer
  value larger than the edges it has to fit between, and an extend with nothing
  in front of it, all did nothing and said nothing — indistinguishable from a
  missed click or a dead tool. AutoCAD answers those two gestures with "Radius
  is too large" and "No edge in that direction"; these now say which of the two
  things went wrong, so you know whether to shrink the value or draw something
  to extend to.

  Fillet and chamfer already *had* the message. It sat inside the commit,
  behind the check every call site returned early on, so the ordinary "too big"
  case could never reach it. An empty gesture — a drag that went nowhere — is
  still silent; that is not a refusal.

- **One unreadable dimension no longer stops the whole document solving.** A
  `.rcam` can name a dimension `type` this build has never heard of — a
  hand-authored or AI-authored file with a typo (File → Open does not validate
  against the schema; that check is on the AI-assistant path), or a file written
  by a later RapidCAM. Measuring it returned `undefined`, which slipped past a
  `=== null` guard, put a NaN in the solver's residual vector and stopped the
  document converging — reported in the status bar as "Over-constrained /
  conflicting", blaming geometry that was fine. It is now ignored, and RapidCAM
  says on load which type it could not read. The same guard covers a *known*
  type whose measurement comes out NaN, which is what a hand-authored
  `"radius": null` produces.

  The renderer had the matching hole: an unknown type still had two readable
  points, so it drew as an aligned dimension labelled with a value nothing had
  measured. Drawing a plausible wrong number is worse than drawing nothing.

- **The solver readout is a control, not a caption.** The canvas has always
  drawn loose geometry blue and the status bar has always reported how many
  degrees of freedom are left, but nothing joined the two — a newcomer saw blue
  geometry and a number with no way to learn they were the same fact, and the
  number could not be acted on. Its tooltip now names the colour, and clicking
  it selects exactly the geometry the canvas is painting, ready for the
  constraint bar. When the loose geometry is all on a hidden or locked layer it
  says so rather than doing nothing.

- **In-app help described solver colours the app never paints.** It promised
  "Fully Constrained (Green)" — there is no green geometry; a fully constrained
  entity returns to its *layer* colour, and that return to normal is the signal.
  Green is the Design Tree's icon. It also offered a "flagged red badge" to
  click to delete a conflicting constraint; no such badge exists, and conflicts
  are resolved from the Design Tree's Constraints section.

- **Solver pre-seeding for text-anchored driving dimensions.** When text expands
  or shrinks, driving dimensions connected between text ink-box points
  (`mid_r`, `mid_l`, etc.) and surrounding geometry pre-seed the connected free
  DOFs to maintain their intended side of the bounding box, preventing the
  solver from falling into inverted local minima.

- **Top bar chrome layout and spacing.** Streamlined top bar element spacing with
  a single right flex spacer, placing the document title directly adjacent to the
  Undo/Redo group and adding a dedicated separator before the Undo button.

- **Shrinking a Kumiko panel no longer blanks the pattern.** A pitch coarser
  than the room left between the frames dropped every opening on the border and
  handed back a bare rectangle, and the only way out was editing the pitch by
  hand. The panel is now drawn at a pitch that fits, and says so; the stored
  pitch is left as you set it. A panel that fits its pitch is untouched.

  Where there is genuinely no room at any pitch, the note now names the
  dimension that ran out — "the frame leaves only 13 mm x 8 mm for the lattice"
  — instead of blaming the pitch, which in that case is the one thing that
  cannot help.

- **A long Properties section title overlapped the controls under it.** The
  section title is a faux fieldset legend — absolutely positioned so it sits on
  the border — so it pushes nothing aside, and the section budgets exactly one
  line of room for it. A title long enough to wrap laid its second line over the
  first row: `Feature · Kumiko Panel (Asanoha)` covered the group's Name field
  by 12px. Titles now stay on one line and ellipsize, with the full text on
  hover, so any long generator or feature name is safe.

- **Generator dialogs ignored the document's units.** Every parameter field read
  and wrote raw millimetres, so an inch project showed `200` for a 7.874" panel,
  the range hints beside them were mm, and generator notes quoted mm at a user
  working in inches — including the ones carrying a number you act on, like the
  suggested cutter diameter.

  Fields now show and accept the document's unit, with a `(mm)`/`(in)` suffix on
  the label, and the suffix and fraction forms come free: `10mm` and `1/2"` both
  work in either kind of document. As everywhere else in the app, a bare number
  is in display units while bare numbers *inside a formula* are already internal
  mm, so `stock / 2` keeps meaning what it means.

  A parameter now declares whether it is a length (`ParamSpec.unit`), because
  nothing else can tell a 20 mm width from 20 teeth, and converting a tooth
  count by 25.4 would be much worse than the bug being fixed. A test fails if a
  new parameter is neither tagged nor plainly dimensionless.

  Editing one field also no longer rewrites the others: a field left untouched
  commits the value it already had, rather than a re-parse of its own rounded
  display text (160 mm → "6.299" in → 159.9946 mm).

- **The 3-D preview no longer ripples on V-bit cuts.** The stock preview used to
  draw a moving tool by stamping its shape at intervals along the path, leaving a
  washboard scallop between stamps — a V-bit engrave showed a 0.64 mm ripple on a
  5 mm groove that the real cutter would cut smooth. The preview now sweeps the
  tool's volume along each segment exactly, so the ripple is zero everywhere and
  the result matches the true tool shape (0.00000 mm error against the ideal
  cone). Most cuts also preview faster, because each cell is now visited once
  rather than once per overlapping stamp.

- **Arc lead-ins now preview the way they cut.** The preview drew every lead-in
  as a tangential line, but a linear lead and an arc lead are not the same: a
  linear lead is tangential and removes nothing, while an arc lead swings out
  along the normal and cuts a real groove. The preview and the G-code emitter now
  share one definition of the lead-in geometry, so what the preview shows is what
  the tool does.

- **The 3-D preview no longer goes white and stays white during a simulation.**
  Reported from a Lenovo TB375FC (2944×1840, 144 Hz): the preview turned into a
  blank rectangle partway through **▶ Simulate** while the rest of the app kept
  working, and never came back. Three things were wrong, in order of how much they
  mattered. The reveal re-uploaded the whole height field with `texImage2D`, which
  *reallocates* the texture rather than writing into it — up to 16 MB of fresh GPU
  allocation on every animation frame, which is the kind of churn a mobile driver
  answers by dropping the rendering context; it now allocates once with
  `texStorage2D` and writes with `texSubImage2D`, and a test pins that twenty
  frames cause zero reallocations. Nothing listened for the context being dropped,
  so the browser never even tried to give it back and the canvas stayed blank for
  the life of the page; the preview now cancels `webglcontextlost` (which is what
  asks for a restore), stops the animation, reports the loss so a device that does
  this can be identified, and rebuilds every GPU object on `webglcontextrestored`,
  landing on the finished part. And the drawing buffer is now capped at 2× device
  pixel ratio, which on a 3× tablet panel is a smaller buffer for no visible
  difference on a shaded surface.

---

- **A profile lead-in no longer swings into the part.** The lead took its side
  from the toolpath's inside/outside setting alone, which is only correct when
  the lap runs clockwise — and the default runs counter-clockwise, where that
  normal points straight at the part. On the enclosure-lid example the lead
  rapided into the finished lid's own top edge and a 6mm cutter took a 3mm bite
  out of it before the lap began. The side is now read from the prepared path's
  winding, so the lead always lands in waste, and the 3-D preview — which was
  worse than the program, gouging in all three cut directions — follows the same
  rule. Adding a lead no longer silently disables the ramped entry.

- **Trimming against a rounded or dogboned rectangle uses the corner it actually
  has.** A shaped rectangle presented its *square* corners when it was used as
  the cutting edge, so a line trimmed against a 20mm rounded corner stopped
  6.8mm short of the arc it should have met, and a line crossing only the space
  the rounding removed was cut in two by a rectangle it never touches. Trimming
  a shaped rectangle already followed its true outline; being trimmed *by* one
  now does too.

## [1.8.0] — 2026-08-09

### Added

- **V-carve halftoning.** An Engrave op on an image, cut with a V-bit, can now
  reproduce the photograph as a halftone *screen* — parallel V-grooves whose
  width carries the tone, the way a printed halftone works — rather than as a
  carved surface.

  A V-bit's groove is `tip + 2·depth·tan(½·angle)` wide, so the row spacing
  stops being a free parameter: it is derived from the bit and the cut depth so
  the darkest grooves just meet, and `halftoneLand` trades peak blackness for a
  visible line texture. Spacing rows finer than a groove — which is what a
  relief wants, for a smooth surface — makes each groove re-cut its neighbours,
  so the result is the depth map dilated by half a groove and the extra rows are
  cutting time spent losing detail. On the default 6 mm 60° bit at 3 mm deep
  that was 21,684 lines and ~21 minutes where the screened version is 3,792 and
  ~4.

  Tone is mapped through *linear light*, not the stored pixel byte. Coverage
  mixes by reflectance — half a row covered reflects about half the light, and
  half the light reads as byte ~188, not the 128 that produced it — so middle
  grey wants about 79% coverage rather than 50%. No single gamma reproduces that
  curve, so it could not have been dialled in afterwards.

  Two limits are reported rather than absorbed: a bit whose flutes run out
  before full depth (the darkest tones flatten together), and a flat-tip bit,
  which cuts a tip-wide groove the instant it touches and so cannot reach the
  highlights at all.

- **Every toolpath type now says what it does.** The Type row in the toolpath
  dialog carries a small cross-section, one sentence, and — where an operation
  does not stand alone — a line naming what has to accompany it. *Relief
  Roughing* leaves a stepped surface and needs an Engrave pass on the same image
  to finish it; that was true before, and written only in a source comment.

- **Open in GEditor.** *Send G-code* now offers a third destination alongside
  gSender and ncSender: [GEditor](https://editor.rapidcam.app), the browser
  G-code editor and 3D simulator. It opens in a new tab with the posted program
  already loaded, so the last look at a job before it cuts can be at the code
  itself — read it, tweak a feed, scrub the backplot — without a download-and-
  reopen detour. There is no address to configure and nothing to test: it is a
  hosted page, not a machine on the shop network.

  The program is handed over by `postMessage` once the editor announces itself,
  rather than packed into the URL. GEditor accepts `?base64=`/`#base64=` too and
  that needs no handshake, but browsers cap URL length at their own undocumented
  figures and an over-long one fails by *truncation* — which would deliver a
  program that ends mid-cut and looks complete. A message has no size limit.

  Two-sided jobs still go a side at a time, and a blocked pop-up falls back to
  the same "download the file instead" offer as an unreachable sender.

- **Crash reports and a solver-health signal.** RapidCAM now records the two
  things that indicate it failed to do its job, rather than only which buttons
  were pressed.

  Uncaught exceptions and unhandled promise rejections are captured with their
  stack trace. Repeats are collapsed to the first occurrence — the canvas render
  loop runs at frame rate, so one bad entity would otherwise report sixty times a
  second — and a session reports at most 25 distinct faults. Failed image and
  script loads fire the same browser event but are *not* crashes, and are not
  reported as such.

  Separately, a sketch that stops converging emits `solve_unconverged` with
  residual, DOF and object counts. It is edge-triggered: a broken sketch
  re-solves on every subsequent edit, so what's recorded is the moment it broke,
  not every keystroke until it was fixed. Solves during a drag are never
  reported, because transient non-convergence mid-drag is normal.

  Both sit behind the **existing** analytics consent — nothing is captured from a
  browser that declined or has Do Not Track set, and errors thrown before the
  user answers the banner are dropped rather than queued. Errors thrown while
  PostHog is still loading *are* held and flushed, but only for a user who had
  already consented in a previous session. The consent banner and Privacy dialog
  now say crash reports are included.

- **Laser jobs from layers.** A layer on a laser document can carry its own beam
  recipe — power, speed, passes, optional kerf and air assist — and say what its
  geometry is *for*: cut, score, engrave, or filled engrave. **Toolpaths from
  Layers** then turns the drawing into a program in one press: one toolpath per
  layer, in layer order, named after the layer. Hidden and workholding layers are
  skipped and reported by name.

  Power, speed and passes are **live**: any toolpath whose geometry all sits on a
  layer takes them at export, so re-tuning after a test cut re-tunes everything on
  that layer without a rebuild. The job *type* is deliberately not live, because a
  cut, an engrave and a fill emit fundamentally different geometry — changing it
  will not silently retype a toolpath you have already previewed.

  Additive in `.rcam` (`layers[].laser`, `operations[].laserOverride`); the schema
  and format guide document both.

- **Drag to draw.** The line, rectangle, circle and polygon tools now accept
  press-drag-release as well as click-then-click. No setting: a click and a drag
  differ by how far the pointer moved, so the gesture is inferred. A press and
  release in the same place is still a click and still arms the second point, so
  existing muscle memory is unaffected. A dragged endpoint snaps exactly as a
  clicked one does, and `Alt` (draw from centre) and `Shift` (ortho) work on a
  drag too.

- **Fonts from the web.** The text tool's font list is no longer whatever is on
  this computer. *Add a font from the web…* searches Google's ~2,000 families,
  previews each in its own face, and downloads the one you pick; a URL box beside
  it takes any other font file. Either way the font is embedded in the .rcam as
  before, so a design still cuts on a machine with no internet.

  The obvious source turned out to be the wrong one. `fonts.googleapis.com`
  serves WOFF2, which is Brotli-compressed and unreadable by the app's font
  parser, so the files come from a mirror of the google/fonts repository, which
  serves the original TTFs with CORS. There is no family index a browser may
  read, so `public/fonts/catalogue.json` is generated by
  `npm run fonts:catalogue` and committed — 2,022 families, 39 KB gzipped,
  fetched only when the picker opens.

  A style is offered only where it has its own file. A variable font is one file
  spanning a weight axis and opentype.js renders its *default* instance, so
  listing "Bold" for one would have handed back Regular outlines and cut the
  wrong thing.

- **Facing / surfacing.** A new toolpath that skims a surface flat — the top of
  the blank, or the machine's spoilboard. It's the one operation with no
  geometry to point at: it takes its extent from the job, so there is no
  rectangle to draw round it.

  It would nearly be a pocket over a rectangle, and the difference is one line of
  geometry. A pocket insets the tool *centre* by a radius so the cutting edge
  stops exactly at the boundary; facing puts the centre **on** the boundary, so
  the cutter runs a full radius past every edge. That overhang is what actually
  cleans up a blank that's a millimetre over size or a degree out of square.
  Rows alternate direction with no lift between them, step down like any other
  roughing pass, and start clear of the material — so there is nothing to plunge
  into.

  **Surfacing the spoilboard is a different job wearing the same clothes**, and
  is treated as one. The machine has to be empty and the datum is the board
  itself, not a workpiece that isn't there — so it is zeroed on the spoilboard's
  own corner, the program opens with a banner saying exactly that, the dialog
  warns before you pick it, and pre-flight raises an **error** if it shares a
  program with cutting toolpaths. One Z zero cannot be right for both, and both
  halves are valid G-code, so nothing downstream could catch it. The 3D preview
  shows nothing happening, because nothing happens to a workpiece that isn't on
  the machine.

- **Rest machining.** A pocket can now cut only what a bigger tool left standing.
  Set *Rest: previous tool ⌀* to the cutter that roughed the pocket, and the
  operation clears its corner radii and any channel it was too fat to enter,
  instead of running the whole pocket again with a small cutter.

  What a round tool can reach is exactly a morphological opening — erode by its
  radius, dilate back — so the leftover is polygon arithmetic rather than a
  guess, and a 90° corner comes out at the textbook R²(1 − π/4). It works with
  all three clearing strategies, accounts for a finishing allowance the earlier
  pass left on the walls, and says so in a comment when there is nothing to do
  (a round pocket, for instance, has no corners to leave).

  The previous tool is stated, not inferred from the other operations in the
  job: which one counts as "the roughing pass" is a judgement about intent that
  the file can't make, and guessing wrong means either cutting air or driving a
  small cutter into stock it was told wasn't there. The cost of stating it is
  that it can go stale, so the **pre-flight check warns** when a rest pass names
  a roughing tool no toolpath in the job uses — the motion it emits is perfectly
  valid G-code for a cutter that isn't there, so nothing else could reveal it.

  The **3D preview** takes off only the leftover too. It has its own model of
  what each operation removes, which didn't know about rest machining, and
  showed the whole pocket coming off while the program cut four corners.

  **Finishing pass** and **corner overcut** work on a rest pass as they do on any
  other pocket. Both were silently inert on one at first — the dog-bone
  especially, whose relief is cut at the corners, which is the entire job of a
  rest pass.

- **Adaptive pocket clearing — the real thing this time.** A third clearing
  strategy that keeps the cutter's radial engagement down to what a straight
  wall step would produce, by replacing any stretch that would exceed it with
  trochoidal circles. The load is then set by the advance per circle rather than
  by the shape of the wall.

  Measured on a 40mm square pocket, 3.175mm cutter, 40% stepover (nominal load
  157°), with a bitmap simulation that shares no code with the generator:

  | | offset | adaptive |
  |---|---|---|
  | worst sustained (p95) | 225° | **160°** |
  | median | 155° | **105°** |
  | L-shaped pocket, p95 | 360° | **195°** |
  | pocket with a narrow neck, p95 | 360° | **175°** |

  It costs travel: the path is 3–4× longer, and posts about 10× the moves. That
  is the trade — machine time for tool life — which is why it is a choice and
  not the default. Trochoidal circles post as arcs; drawn as line segments they
  came to 20,876 moves for that pocket, against 2,080 fitted.

### Changed

- **The toolpath dialog uses the full window height.** It opened below the
  constraint and align toolbars — bars that are empty at that x — and was capped
  at 82% of the viewport regardless of where it sat, so dragging it upward
  gained nothing. It now opens near the top of the window and fills to the
  bottom from wherever it is. In a 901 px window that is 877 px of dialog
  instead of 739, which is the difference between scrolling for the Geometry
  section and not.

- **What was labelled "Adaptive" in the pocket dialog was not adaptive.** It is
  contour-parallel offset clearing, and its load follows the shape of the wall:
  the innermost loop is a full-width slot in solid stock (360°, fully buried),
  a corner runs about 1.5× the straight-wall load, and a neck narrower than two
  passes is another slot. The help page claimed it "keeps constant tool
  engagement", which is precisely what it does not do. It is now called
  "Offset (contour-parallel)" and described accurately. Nothing about how it
  cuts has changed — the flat-mill golden proves that.

- **A profile now spirals into the cut instead of plunging straight down.** Every
  profile pass used to begin `G1 Z<depth>` at the plunge feed — the tool driven
  axially into solid stock at each stepdown, on every shape, with a
  non-centre-cutting end mill as likely as not. It now descends around the
  contour itself, the way pocket entries always have; a circle does it as true
  helical interpolation (`G2` with a `Z` word) so the entry stays one arc per
  turn. The `Ramp angle` setting, which already governed the pocket helix, now
  governs this too.

  Three cases deliberately keep the plunge: a **lead-in** (the lead *is* the
  entry, and it starts off the contour), the **finishing lap** (its centre sits
  in the rough kerf, so it drops through stock already cleared), and the part of
  a **tabbed** pass below the tab tops — a helix laps the whole contour, so
  descending past a tab would machine away the thing holding the part in.

  Expect slightly longer cycle times: the entry costs about one extra lap per
  stepdown, which is what buys the gentler descent.

### Fixed

- **Reopening an image-bearing design from Recents destroyed the picture,
  silently.** The Recents list cached a copy stripped of fonts and images to fit
  the browser's storage quota — correct for drawing the list, wrong for opening,
  which is what it was also used for. The reopened design held an image entity
  whose pixels nothing had registered: an empty dashed rectangle on the canvas,
  no warning, and a save that wrote the design out without its image.

  The faithful document now goes to IndexedDB and is read when an entry is
  actually opened; the stripped copy stays in local storage for the welcome
  screen's first paint only. A file arriving without its pixels now warns, on
  every load path — the check existed but had never been wired up, while its
  font-side twin had guarded that half for years.

- **The 3-D preview ignored the tool library.** It drew every operation with the
  tool numbers stored on the operation itself, so editing a tool in the library
  moved the toolpath and not the picture of it.

- **Later stepdown passes of an image relief re-cut air.** A row already at its
  final depth was traced again at exactly the depth it was already sitting at,
  for the row's whole length — on a shallow image, most of every pass after the
  first.

- **Text in about one font in eight produced no toolpath, and could break the
  canvas.** opentype.js applies OpenType feature substitutions when it maps a
  string to glyphs and throws outright on a lookup format it doesn't implement.
  Roboto — the most-used font on Google Fonts — is one of the fonts that trips
  it. The throw reached the canvas render loop and G-code generation, so a
  document using such a font (loaded from disk, or opened from a .rcam that
  embedded one) could fail to draw at all.

  Text is now laid out glyph by glyph when the shaper refuses, advancing by each
  glyph's own width and kerning pair. Where both paths work the output is
  byte-identical, so nothing changes for fonts that were already fine.

- **The help page documented a machine sender the app has never had.** A whole
  section described a "Direct WebSerial USB Machine Sender" — one-click USB
  connection to GRBL controllers, jog controls, a digital readout, zeroing and
  probing, live feed and spindle overrides, feed hold and soft reset — none of
  which exists. `navigator.serial` appeared nowhere in the app but that page.
  What RapidCAM actually does is hand the program to gSender or ncSender over
  their local APIs, or open it in GEditor. The section is gone, along with the
  WebSerial step in the getting-started workflow, and a guard now checks the
  claim against the code: it only allows the help to describe a serial
  connection once `navigator.serial` genuinely appears in `src/`.

- **The help page described single-stroke Hershey fonts as built in.** They
  aren't, and never were — the app bundles Roboto Regular and Bold, both outline
  fonts, and the word "Hershey" appeared nowhere else in the repo. The font
  sections now describe what actually happens to text, and a drift guard in
  `test/helpContent.test.ts` fails if the app is again said to ship a font it
  doesn't have.

- **Kerf direction on a cut layer containing holes.** The beam must run *outside*
  an outline and *inside* a hole for both to finish at the drawn size. A single
  cut layer used one direction for both, so with a kerf set every hole came out a
  full kerf oversize — silently, since the toolpath and preview both looked
  right. A kerf-compensated cut is now split by containment, holes first.

- **Delete Layer was unreachable on a laser document.** The Layers panel row was
  already at its width limit; the beam toggle pushed Delete 30px outside the
  panel. Row sizing now fits every control, with `flex-wrap` as a backstop so a
  control added later makes the row taller rather than silently out of reach.

- **Refusing to draw a shape now says why.** All four two-point tools silently did
  nothing when snapping collapsed a shape to zero size — the same "my drag did
  nothing" that drag support exists to fix. They now explain the refusal.

- **The layers panel could emit an unrunnable `F0` program.** Its speed field had
  no lower bound, while the toolpath dialog clamps to 1 and the file schema
  forbids anything at or below zero. Now clamped to match.

- **Tile and Two-sided were offered on machines that refuse them.** Both require a
  flat mill but were hidden only for a rotary, so a laser document showed two
  enabled buttons that toasted a refusal on every click.

- **`renderOps()` ran before the CAM panel's buttons existed**, so every
  machine-specific button sat at its default visibility until the first document
  change happened to correct it — "Manage Tools" showing on a laser, "Material
  Test" on a mill.

- **Documentation declared the wrong format version.** `llms.txt` told authors to
  emit `"version": 2` and the README called v2 current, while the schema requires
  `3` — so an AI following the published guidance produced a file that failed
  validation.

---

---

## [1.7.0] — 2026-07-31

Machine settings find their home. A drawing is now a drawing: `.rcam` v3 drops machine
configuration from the file, so a shared design reconciles against whatever router opens
it, and the three overlapping dialogs that each asked a piece of the same question now
ask it once. The machine can describe itself in return — an optional bed size buys a
pre-flight travel check — and the stock finally leads, with the sheet derived from it
rather than the other way round. Alongside that: saved laser material presets, a
constraint solver that no longer folds on a big document (a 500-hole drag went from two
minutes to under half a second), and two DXF import fixes.

### Added
- **Optional machine bed, with a pre-flight travel check.** Tell the app how much travel
  your machine has and a job that needs more is reported before you cut it. **Unset is
  the default and stays fully usable** — blank means blank: no finding, no nag, no
  guessed size, pinned as a test rather than left to implementation. Requiring a bed size
  before you can draw is exactly the setup friction this app exists to avoid. The bed
  rides `GCodeOptions`, the channel that already carries the machine's contribution to a
  program, so every lint context receives it with no new plumbing.
- **Saved laser material presets** — power, speed, passes, kerf and air assist per
  material, stored on the machine and loadable straight into a toolpath. The Material
  Test grid already burned a power×speed sweep; there was no way to keep the cell that
  worked. Deliberately **seeds nothing**: a ⅛" end mill is a ⅛" end mill on any router,
  but "3 mm ply cuts at 100% and 300 mm/min" is true only of the tube, lens, material
  batch and machine it was measured on, and a laser running too slowly at high power
  starts a fire rather than spoiling a part. Presets are a personal shortcut and are
  never referenced by id from a saved `.rcam`, so a shared design carries the numbers it
  was cut with, not a dangling pointer to a recipe the opener never had.

### Changed
- **`.rcam` v3 — the file is a drawing, not a job ticket.** `postProcessor`,
  `hasToolChanger` and the machine half of the rotary block (`axisWord`, `arcTolerance`)
  leave the file; the machine profile owns them. The rotary block is **split** rather
  than dropped, because it was always two things wearing one name — diameter, wrap axis
  and zero *are* the job (the cylinder is the stock) and stay. Everything v3 drops is
  recoverable from the opener's own machine, which is what makes dropping it safe.
  Migrations now chain (v1 → v2 → v3), and all 13 bundled files were regenerated through
  the real parse → migrate → serialize path rather than hand-edited.
- **The sheet is derived from the stock, not the other way round.** Stock is what you
  typed — never derived, never adjusted. The sheet is generated: the bed when one is
  configured, otherwise the stock plus a 50 mm margin on every side (clamps overhang the
  blank and are drawn as geometry, so there has to be sheet to draw them on). Typing a
  sheet size overrides it for the session. A bed smaller than the stock still wins —
  that's a real problem the travel check should report, not one to hide.
- **"Work area" is now "Sheet"**, and Project Settings' "Program End" group is "End
  Position" so it stops colliding with Machine Settings' "Program end" G-code snippet.
  One name was being asked to mean both the drawing frame and the machine's bed; its own
  comment read "the drawing/travel frame", unresolved in the source, which is exactly why
  it kept reading as a machine setting.
- **New Project stops asking for machine configuration.** Post-processor, auto tool
  changer and coolant are Machine Settings' to own; two dialogs asking the same question
  is what made "where do I find this" unanswerable. Machine *type* stays, because head ×
  stock is a property of the design. A note says where the others went rather than
  letting three controls silently vanish.
- **Fixture pre-flight says what to do, not just that something is wrong.** A rapid over
  a clamp names the figure ("Clearing them needs Z ≥ 12 mm"); a cutting move says it
  can't be lifted and deliberately offers no height, because raising Z there would only
  make the tool miss the part. A clamp with no height set now asks for one instead of
  printing "Infinity".
- **Big documents stay interactive.** The constraint solver built one global system no
  matter how the document was actually connected — a 500-hole plate is 500 independent
  2-variable problems being solved as a single ~1500-variable one. It now partitions
  into connected components and runs the existing solver per component, no new maths.
  The DOF-status pass got the same treatment, and an idle hover no longer repaints a
  scene that hasn't changed:

  | | before | after |
  |---|---|---|
  | drag, 500 holes | 119,214 ms | 391 ms |
  | DOF status, 2000 holes | 2,998 ms | 45 ms |
  | hover, 2000 entities | 268 ms | 16 ms |

- **Two permanent "select something" hints removed** — "Select geometry to add a
  constraint" and "Select an item + the shape to centre it in" said what the disabled
  buttons beside them already said. The constraint bar's element is shared with real
  messages, so only the placeholder went and the no-selection branch now clears it.

### Fixed
- **An imported DXF outline can be profiled again.** DXF outlines arrive as runs of
  *open* polyline joined by separate arcs (a bulged segment becomes a true arc on
  import, so a rounded shape is never one entity). The CAM dialog's selection check
  required polylines be closed, which broke that geometry two ways: picking a single
  polyline run was refused outright — *"None of the selected geometry can be used by
  this operation type"* — and picking a whole outline was **accepted with the polyline
  runs silently deleted from the op**, leaving the arcs alone, no longer a closed chain,
  and a toolpath that cut nothing. The only symptom of the second was an empty 3-D
  preview. Double-click chain-select was gated by the same check, so it also stopped
  dead at every polyline run. Closedness was never the right test: the generator chains
  open curves into loops before cutting, which is why lines and arcs — never closed on
  their own — have always been accepted, and an open polyline chains identically. On the
  file that turned this up, 21 of its 71 outlines were affected; all 71 now cut.
- **A DXF that declares no units is no longer assumed to be millimetres.** `$INSUNITS`
  only arrived in DXF R13, so pre-R13 files (`AC1009` — still what a lot of hobby CNC
  drawings ship as) carry no units at all, and plenty of modern exporters omit it too.
  Those imported at 1 mm per drawing unit, which put an inch drawing on the canvas
  **25.4× too small** — a 737 mm sheet of clamps arriving as a 29 mm smudge. The only
  trace was a 6-second toast that a repair message could push off the end of the line.
  Import now stops and asks, showing what the drawing measures under each reading
  (`Inches — imports at 736.7 × 230.7 mm` / `Millimetres — imports at 29 × 9.1 mm`) so
  the answer is obvious by eye. The likely reading is preselected from the file's
  `$MEASUREMENT` flag, or failing that from the drawing's own size. Dismissing the
  prompt cancels the import rather than guessing. The question is settled before any
  geometry reaches the document, because the gap-welding repair pass that follows works
  to absolute millimetre tolerances and only means anything at the right scale.
  Files that *do* declare `$INSUNITS` are unaffected and never prompt.
- **A rotary job no longer trips the travel check.** A laser rotary emits the wrapped
  axis on an ordinary linear word in surface millimetres, so a ⌀300 cylinder looks like
  ~940 mm of Y travel while the axis turns on the spot — the check would have called a
  perfectly good tumbler job impossible on any 400 mm laser. The bed is now withheld for
  rotary documents rather than reporting travel the machine never makes.
- **The laser preset manager can edit everything saving captures** — kerf width and air
  assist were recorded and restored but not editable, so a wrong kerf could only be
  corrected by re-saving the whole recipe. Kerf now appears on cut recipes only, matching
  the toolpath dialog, and is written only where it means something.
- **The work-area → sheet rename reached the control inside the group**, which had been
  left saying "Fills work area" under a heading reading "Sheet", plus two agent-facing
  strings published in `llms-full.txt` that were still telling agents the old name.

## [1.6.0] — 2026-07-25

Lasers get the rotary. A beam machine can now work on cylinder stock — tumblers,
bottles, pens — with the unrolled canvas, wrap hint and carved-cylinder preview the
mill already had. Alongside it: every export opens a confirm-before-you-cut preview
with a backplot and a run-time estimate, photo engraving can dither, placed images
can be sized by constraints, and an Align toolbar centres one shape inside another.

### Added
- **Laser rotary machining** — a new machine type, **Laser — Rotary (cylinder)**, engraves and cuts around a rod: tumblers, bottles, pens, bats. It combines the beam head with the cylinder stock model, so everything the rotary mill already had now applies to a laser — New Project asks for the stock as **Length × Diameter**, the wrapped canvas dimension stays locked to π·diameter (so the design covers exactly one revolution), the canvas shows the **wrap hint**, and the 3-D preview renders the burn on a **cylinder**. Export posts by **axis substitution** rather than wrapping: the wrapped axis stays an ordinary linear word in *surface millimetres*, and the program carries a banner stating what one revolution must measure so you can set the rotary's steps/mm from it (`Y steps/mm = steps-per-revolution / 251.327`). That is deliberate, not a shortcut — GRBL 1.1, which drives the great majority of laser rotaries, has no 4th axis and would reject an `A` word, and the drawing is already in the surface millimetres a substituted axis wants. The mill-only rotary controls (rotary axis word, Z0 reference, arc tolerance) hide for a beam, which emits none of them. Adds `"laser-rotary"` to `machineKind` in the `.rcam` format and JSON Schema.
- **Rotary wrap hint on the canvas** — a `mill-rotary` document now shows, in the flat top view, what it becomes on the rod: a **degree ruler** down the wrapped axis (quarter turns labelled, finer graduations as you zoom in), faint **quarter-turn guides** across the design, the two **seam** edges that meet when the sheet is rolled up, and a readout of the cylinder (`A ⟳ Ø50.0 mm · 360° = 157.1 mm · length 200.0 mm`). The ruler is drawn from the same numbers the post emits, so it also exposes the non-obvious part: **A0 sits at the work origin, not at the canvas edge** — a centred origin means the design runs −180°…+180°, and the A0 line is drawn through it. If the canvas ever stops being exactly one turn (a hand-edited file that broke the diameter↔canvas lock), the hint says so and keeps counting past 360°. Toggle it from **View ▸ Rotary Wrap Hint** (offered only for a rotary machine).
- **Resize an image with constraints** — a placed image is still **rigid** by default (a constraint on a corner moves it), but its Properties panel now says what constraints *may* change about it: **resize**, **rotate**, both, or neither — with **Lock aspect** deciding whether a resize stays uniform. That checkbox now governs the solver as well as typed edits, so an image can no longer claim locked proportions in the panel while the solver quietly distorts it. The headline use is **calibrating a scan**: allow resize, dimension a feature of known size on the image (edges and corners are dimensionable), and the whole image scales to suit — with the aspect ratio exact rather than approximately converged, because width and height are then one degree of freedom. Allowing both resize and rotate lets two pinned corners place, size and turn the image in one go. Grant only the freedom you need: each spare one is another way for the solver to satisfy a constraint the wrong way — a free angle meets a size dimension by tilting, and a free size meets a "level this edge" constraint by shrinking the image away. Adds optional `constraintResize` / `constraintRotate` flags to the `.rcam` format and JSON Schema (both omitted = rigid, so existing files are unchanged).
- **Export preview** — clicking **Generate G-code** now opens a confirm-before-you-cut screen: a top-down **backplot** of the actual posted program (rapids dashed/faint, cutting moves solid), the **estimated run time**, the job summary (toolpaths, stock, cut/rapid split), the target filename, and any **pre-flight findings** — all in one place, with **Export** / **Cancel**. It replaces the plain pre-flight confirm on the main export path (errors still gate behind an "Export anyway" button). The backplot is drawn from a new pure G-code→toolpath parser (`src/cam/gcodePath.ts`).
- **Job run-time estimates** — every toolpath card now shows an estimated cut time (⏱), and the generated G-code carries an `; Estimated run time:` header (total, split into cutting vs rapid). The estimate parses the actual posted program — feed moves at their feed rate, rapids at a default traverse rate, arcs by true arc length — so it covers mill, laser, and rotary (inverse-time) jobs alike and always matches what will run. It's a constant-feed ballpark (acceleration/deceleration and dwell aren't modelled, so jobs with many tiny moves run a bit longer in reality). Per-op estimates are computed off the render path and cached, so large raster/relief programs don't stall the toolpath list.
- **Dithered laser photo engraving** — a raster (image) engrave can now reproduce tone with a **1-bit dot pattern** instead of modulating beam power per dot. On diode lasers the power→burn response is very non-linear, so greyscale mid-tones come out muddy; dithering fires every dot at full power and lets *dot density* carry the tone, which maps far more predictably onto how a material scorches. Choose the algorithm in the engrave dialog's new **Dithering** dropdown: **Floyd–Steinberg** (the classic all-rounder), **Jarvis** (wider diffusion — smoother/softer), **Atkinson** (drops ¼ of the error for higher contrast — clean on wood and anodised aluminium), or **Ordered (Bayer)** (a fast, regular 8×8 pattern). Error-diffusion modes scan in a serpentine order to avoid directional artefacts. A live **magnified pattern swatch** under the dropdown shows the selected method's dot texture at one pixel per dot (the difference between methods is the dot arrangement, not the tone, so it's invisible at normal preview zoom). When dithering is on, **Min power** no longer applies (every dot is full power) and hides itself. The posted G-code carries the actual 1-bit dot pattern; the 3-D preview shows the resulting **tone** (a dither pattern's density-average is the source tone, and the height field is coarser than the dot pitch, so it reads the same as a greyscale engrave — which is what the burn looks like from a viewing distance). Adds an optional `rasterDither` field to the `.rcam` format and JSON Schema (omitted = greyscale power, so existing files are unchanged).
- **Align / Center** — a new **Align** toolbar (and right-click entries) centres the selected item(s) inside a container in one click: **Center H**, **Center V**, or **Center** (both). Select the thing to move plus the shape to centre it in — a rectangle (including one drawn as four separate lines), a circle, or another block — and click. The relationship is **fully live but one-way**: the mover re-centres as you edit it *and* follows the container when the container is moved or resized, while the container itself never moves. Implemented as a directional `center` constraint (the solver snapshots the reference centre each solve, so it drives the mover without ever being dragged by it); a reference with no single centre point uses the midpoint of its two diagonal corners. Adds the `center` constraint type to the `.rcam` format and JSON Schema.
- **Text is dimensionable** — a text entity now exposes its ink-box corners (`bl`/`br`/`tr`/`tl`), edge midpoints, and `centre` as snap/pick points, so you can dimension a text block's width/height or its distance from a nearby edge, and constrain those points like a rectangle's. The points are derived from the anchor plus the live glyph extents, so a constraint on one translates the (rigid) text and re-solves as the string is edited.

### Fixed
- The 3-D preview shades a **rotary laser** as a burn. The cylinder surface shader carried its own copy of the albedo ramp, and that copy only had the milled-wood branch, so a laser rotary rendered as a freshly machined dowel instead of a scorched one. Both surfaces now share one shading routine, so a burn looks the same on a board as on a rod.
- An **area-fill engrave previews solid** instead of hollow. The preview rasterized every engrave as a stroke of its outline whatever `laserFill` said, so filled lettering posted a solid burn but previewed as outlines. The preview now asks the laser generator for the geometry it will actually burn, so the picture and the program agree.
- The rotary wrap no longer drops inline words it doesn't interpret when it rewrites a motion line — above all a laser's `S` power (`G1 X.. Y.. F.. S255`), which would have vanished from every wrapped cut move and left the beam un-commanded. Words on an arc are now carried onto every chord it flattens into, so the beam can't drop out part-way round.
- Editing a text entity's string/font/size/angle from the Properties panel now re-solves, so a centring or alignment constraint re-flows to fit the change.
- Text centred against the bundled default font now stays centred when a design is reopened (the solve waited for the async font to load).
- A dimension drawn across a single text block's own box is created as a **reference** dimension (a text's size lives in its font, not the solver, so such a dimension can't drive it).

## [1.5.0] — 2026-07-11

Rotary jobs can zero to the cylinder centre, so the posted program lines up with
gSender's native rotary preview with no extra setup.

### Added
- **Rotary zero reference (surface or centre)** — a rotary (4th-axis) job can now choose where **Z0** sits: **Stock surface (top)** — the existing convention (touch off the cylinder top, cuts run negative) — or **Rotary centre (axis)**, the native rotary convention where Z0 is the axis of rotation, the surface sits at `Z = radius`, and cuts run toward the centre. Pick it in **Machine Settings** or **New Project** (shown for a rotary machine). Centre-zeroing matters for **gSender**: a centre-zeroed program renders correctly on the cylinder with **no** "Visualize non-center zeros" toggle, so the header's `; Cylinder Dia:` hint is omitted for that mode (surface-zeroed exports still emit it and still need the toggle). Whichever you choose flows through to both file export and **Send to gSender**. Adds an optional `zero` field to the `.rcam` `rotary` block (omitted = `"surface"`, so existing files are unchanged).

## [1.4.0] — 2026-07-10

Rotary (4th-axis) machining lands end to end — model on the unrolled cylinder,
post a wrapped A-axis program, and preview it as a real dowel — alongside
two-sided flip machining, positioned stock with fixtures, pre-flight G-code
checks, and a Send-to-gSender handoff.

### Added
- **Two-sided (flip) machining** — machine both faces of a part from a single drawing. Tag each toolpath **Top** or **Bottom** in its dialog, then **Generate G-code** produces a **side-A** program (the top ops, ending with **registration dowel-pin holes** bored through the stock into the spoilboard) and a **side-B** program whose geometry is mirrored about the flip axis so features line up through the part. Flip the stock onto the pins, re-zero, and run side B; the two files download as a zip (or hand them to gSender — side A, flip, then side B). Mirroring is done at the entity level, so leads, tabs, dogbones, and climb/conventional direction all come out correct on the reverse, and bottom-face **text engraves mirror-imaged** so it reads correctly from the back. A pre-flight check warns about asymmetric pins, a boring tool that can't cut a clean hole, and a top-side through-cut that would free the part before the flip. The 3D preview gets an **A/B side toggle** to see each setup as it will sit on the machine. Set it up from **Toolpaths → Two-sided (flip)…** (milling jobs). Adds an optional `flip` block and per-operation `face` to the `.rcam` format.
- **Rotary / 4th-axis machining** — a new machine type, **CNC Mill — Rotary / 4th axis** (alongside Mill and Laser in Machine Settings and New Project), machines around a cylinder: spoil rods, columns, rolling pins, pens. The drawing canvas becomes the **unrolled cylinder surface** — New Project asks for the stock as **Length × Diameter** (plus a radial wall / cut depth), and the wrapped canvas dimension is locked to π·diameter so the design always covers exactly one revolution (a straight line across the wrap becomes a **ring**, a diagonal becomes a **helix**). Every toolpath type works unchanged: at export the finished flat program is wrapped — the wrapped axis posts as **A/B rotary degrees** (arcs flattened to chords within a set tolerance) with **G93 inverse-time feed** so combined linear+rotary moves run at the commanded surface speed, restoring G94 at program end. Touch Z off the **top of the cylinder**. Pre-flight advisories catch a bad diameter or a flip/rotary clash. Adds `machineKind: "mill-rotary"` and a top-level `rotary` block to the `.rcam` format; see the bundled **Rotary Spiral Dowel** example.
- **Positioned stock & workholding** — the stock blank can now be a **placed rectangle inside a larger machine work area** instead of always filling the canvas (Settings gains separate **Work area** and **Stock** groups; the WCS origin follows the blank; the renderer draws the block). Layers gain a **fixture** flag: closed shapes on a fixture layer are **clamps/workholding**, not part geometry — drawn amber-dashed, never machined, toggled from the layers bar — with an optional per-layer **clamp height** above the stock. Adds `stockRect` and layer `fixture`/`fixtureHeight` to the `.rcam` format.
- **Pre-flight G-code checks** — every export (and gSender send) now lints the posted program first and shows the findings in a confirm dialog before any file is written: **rapids that travel sideways below the stock top** (a missing retract would plough through material), **moves outside the stock envelope** while engaged, **cuts below the stock bottom** (fine for a deliberate through-cut, flagged in case it isn't), **straight plunges fed at or above the cutting feed**, **a manual tool change with no active pause** (M0/M6), and **moves that would hit a fixture/clamp** (honouring each clamp's height for safe-Z rapids over it).
- **Send to gSender** — post the generated program straight to a running [gSender](https://sienci.com/gsender/) over its local API instead of downloading a file (configure the URL once in settings). A two-sided flip job sends **side A**, waits for you to flip onto the pins, then sends **side B**.
- **Three new bundled examples** — a **V-Carve Sign** (v-carve + chamfer sharing one v-bit through the tool library, tabbed profile cut), a **Laser Coaster** (ring engraves, fill-engraved lettering with overscan, kerf-compensated cut), and a **Rotary Spiral Dowel** (rings, helical flutes, and axial text on the unrolled cylinder). The format guide gains the missing `vcarve`/`score` rows and rotary/`circle-gap` documentation, and every bundled example is now also **behaviourally tested** (loads, solver converges, posts G-code) on top of schema validation.
- **Rotary G-code carries a diameter comment for visualizers** — the wrapped program's header now emits a machine-readable `; Cylinder Dia: <mm>` token (the DeskProto convention). Rotary senders such as **gSender** read it to wrap the toolpath preview around the cylinder instead of drawing the A-axis moves flat — in gSender, enable **Config ▸ Rotary ▸ "Visualize non-center zeros"** so it also offsets our surface-zeroed path onto the cylinder. The banner also spells out the surface-zero convention (Z0 = top of the cylinder).
- **3D preview shows the rotary cylinder** — for a rotary (4th-axis) job the built-in 3D cut preview now renders the carved stock as a **cylinder** — the engraving wraps around the dowel, rings stay rings and diagonals spiral into helical flutes — instead of the flat unrolled slab, and you can orbit the camera right under the dowel to inspect the underside. The unrolled/flat preview for ordinary milling and laser is unchanged.

### Fixed
- **Rotary `.rcam` files validate against the published schema** — the schema's `machineKind` enum was missing `"mill-rotary"`, so a saved rotary project failed validation against `rapidcam.app/schema/rcam-v2.schema.json` even though it loaded fine.
- **A rotary job can no longer be zeroed to a nonexistent "bed"** — a cylinder has no bed, but the Z-origin picker still offered "Bed" for a rotary machine. Choosing it shifted every Z by the radial wall thickness, so cuts posted high and the tool cut air while the header still claimed "Z0 = top". Rotary jobs are now always surface-zeroed on the cylinder top: the export ignores a stray bed origin on a cylinder (so old/hand-edited files are safe too), and the Z-origin control is locked to "Top of stock" for a rotary machine in both New Project and the settings panel.
- **Rotary cylinder preview no longer mirror-images the design** — the 3D cylinder preview wrapped the surface with the wrong handedness, so engraved text read reflected (most visibly on the underside). Preview-only — the G-code was always correct. The wrap now matches the flat preview's orientation. (No effect on any exported program.)

## [1.3.0] — 2026-07-04

DXF interchange lands in both directions — bring parts in from Fusion, LightBurn,
or a box-joint generator and hand them back out to a laser or cutting service —
alongside a round of dialog and modality hardening.

### Added
- **DXF import** — **File → Import DXF** brings parts in from the rest of the CNC ecosystem (Fusion exports, LightBurn libraries, box-joint generators, laser-cutting services). Reads LINE, CIRCLE, ARC, POINT, LWPOLYLINE and legacy POLYLINE — **bulged polyline segments become true arcs** (not tessellation), so the arc-fitting G-code posts keep real `G2`/`G3` moves — plus SPLINE (NURBS, tessellated), ELLIPSE (tessellated), and INSERT block references expanded with rotation and uniform scale. Honours the file's `$INSUNITS` (inch files scale to mm automatically; unitless files assume mm with a note). Imported geometry arrives selected, grouped under the filename, and the view zooms to fit; anything unsupported (TEXT, HATCH, dimensions…) is skipped with a warning summary instead of silently dropped.
- **DXF export** — **File → Export DXF** writes the drawing as a minimal DXF for handoff to LightBurn, QCAD, LibreCAD, Fusion, or a cutting service: true ARCs, closed/open LWPOLYLINEs, **béziers as exact SPLINE curves** (a cubic bézier is a degree-3 NURBS — no tessellation), POINTs, and text as engraveable outline polylines (falls back to a DXF TEXT entity when the font isn't available). Layer names are preserved; construction geometry and hidden layers are excluded. Export → re-import round-trips exactly.

### Fixed
- **New Project no longer inherits the old project's CAM state** — creating a new project used to carry over the previous drawing's toolpath operations, variables, bindings, groups, layers, and job metadata (e.g. an old mill profile op showing up in a fresh laser project). The document reset now clears every field.
- **Dialogs are properly modal** — editor keyboard shortcuts (Ctrl+N/O/S, undo, Delete, tool keys) no longer fire underneath an open dialog, **Escape** now closes the topmost dialog, and switching projects closes any dialog left open. This now applies across every dialog (New Project, Tool Library, toolpath editor, array/pattern generators, text, image adjust, material test, machine settings, share, feedback, privacy, and about). The pre-emptive browser confirm before **File → New** is gone: the New Project dialog itself shows a discard warning only when there's real work, so Cancel never loses anything.
- **Styled confirmations replace browser popups** — deleting a layer or a library tool, opening a recent file or example over unsaved work, and the missing-font export check now use in-app dialogs (and **Ctrl+O** now asks before discarding unsaved work — it previously didn't ask at all).
- **Toolpath cards no longer truncate** — the operation name and tool summary now use a two-row layout instead of squeezing into one line ("Pr…").
- **G-code export confirms** — generating or exporting toolpaths shows a toast with the file name instead of a silent download.

## [1.2.0] — 2026-07-04

Parametric modelling comes to RapidCAM: type variable formulas straight into
property fields, reference variables from other variables, drive and constrain
engrave images, and rough deep relief carves with a coarse tool before the
finish pass.

### Added
- **Parametric formulas in property fields (circle radius)** — you can now type a variable formula straight into a scalar property field instead of adding a dimension: enter e.g. `plateW/2` in a circle's **Radius** and it's driven by that formula (shown with an **ƒx** badge; click it to unbind, or type a plain number to go back to a literal). Under the hood it's a *headless binding* fed to the same constraint solver as dimensions — so a formula and a geometric constraint reconcile through one channel (no conflict), and over-constrained detection covers both. Stored in the `.rcam` as a top-level `bindings` array (additive). This is the first field wired; more scalar properties (arc radius/angles, and images) follow.
- **Parametric formulas now work across the common property fields** — building on circle radius, you can type variable formulas into an **arc**'s radius/start/end, a **line**'s length, and a **rectangle**'s W/H (all with the `ƒx` badge, click-to-unbind, and red flag when broken). Scalar-DOF fields (radii, arc angles) use headless bindings; measurement fields (line length, rect W/H) use *hidden driving dimensions* — a dimension that constrains the geometry through the solver but draws nothing on the canvas. Angle fields keep their degrees while the underlying scalar stays radians. New `.rcam` `dimension.hidden` flag (additive).
- **Variables can reference other variables** — a variable's value may now be a formula built from *other* variables (e.g. `margin = width * 0.1`), evaluated in dependency order so declaration order doesn't matter. Reference cycles (including a self-reference) are detected and leave those variables at their last value instead of looping. Plain lengths (`50mm`, `1/2in`) still parse unit-aware as before.
- **Parametric image sizing** — an engrave image's **Width**, **Height**, and **Angle** in the Properties panel now accept **variable formulas** (e.g. `plateW/2`), re-evaluated whenever a variable changes, so images resize/rotate parametrically alongside your other geometry. A pure number stays a literal; a formula shows the `ƒx` badge (click to unbind). This runs through the **same headless binding + solver** as every other scalar field — an image is now an ordinary solver body with `w`/`h`/`angle` scalar DOFs (no separate image formula path). **Lock aspect** persists on the image as an edit-time convenience: editing one of width/height writes a proportional value/formula to the other. Formulas are stored in the top-level `bindings` array (`scalarKey` `"w"`/`"h"`/`"angle"`); legacy files with the earlier `image.widthExpr`/`heightExpr`/`angleExpr` fields auto-migrate to bindings on load.
- **Images can be positioned with constraints** — an image now exposes its four **corners** and **centre** as snap/pick points, so you can constrain them to the rest of the sketch: e.g. an image corner *coincident* with a hole centre, or the image centre on a point, or a corner *on* a line/circle. The image reflows to follow when the geometry it's pinned to moves — so an engraving stays put relative to the part it decorates. An unconstrained image is treated as a **rigid body** (a constraint translates it; its size/rotation are set in the Properties panel or by formulas, not distorted to satisfy a single point constraint). Uses the same solver as every other constraint — no new `.rcam` fields (constraints already reference points by `{entityId, key}`; the new keys are `c0`–`c3` and `center`).
- **Broken parametric formulas are flagged, not silent** — if a formula (a driving dimension, a bound property field, or an image size/angle field) references a variable that's been deleted, the input is now outlined in red and a bound field's badge turns to a **⚠** (hover explains) instead of silently holding its last value — which could otherwise post a wrong toolpath.
- **Relief roughing (mill)** — a new **Relief Roughing (image)** toolpath clears the bulk of a greyscale-image relief in flat Z-levels with a coarse flat / bull-nose tool, down to a **finish allowance**, so the ball-nose relief **Engrave** (finish) pass only has to skim the last of the material. This makes deep photo/relief carves practical: the flat tool hogs out the waste fast, then the finishing bit gets a smooth surface without ever plunging full depth. It rasters at the tool's stepover, steps down in passes, **ramps into each cut** (rather than plunging straight down — easier on a flat end mill), hops over uncut areas at a low clearance, and shows a live cut-time estimate plus the roughed staircase in the 3-D preview. Add it *before* the finish Engrave op (with its own flat tool), and match its depth/stepdown/stepover/tone-curve/invert to the finish op — the toolpath list **warns** if a roughing op would cut deeper than its finish op's final surface (a gouge). New `.rcam` op `type: "relief-rough"` (additive).
- **File → Start Screen** re-opens the welcome splash on demand (Examples, Open, Restore Draft) instead of it only appearing at page load. When reopened mid-session it's dismissable (Esc or click outside), and its **New Project** goes through the same guarded path as File → New (confirms before discarding unsaved work).

## [1.1.0] — 2026-07-01

### Changed
- **CAM: Curved profiles with holding tabs now post smooth arcs.** Arc-fitting previously ran only on tab-free profiles; a profile *with* tabs was linearized to G1 facets end to end. Now each material-cutting run between tabs is arc-fit to G2/G3 (the tab bridges stay straight G1 at their raised height, as before), so a tabbed circle or filleted part cuts smoothly instead of faceted. Straight-edged tabbed profiles are byte-identical. The arc-fit keeps its ≤tol faithfulness guarantee, so no toggle is needed.
- **Constraints/dimensions on a polyline survive vertex edits.** Each polyline vertex now carries a stable id, and point keys (`v<id>`, `mid_<id>`) and segment-as-line refs (`<polylineId>#<startVertexId>`) are built from it instead of the array index. Previously, chamfering/filleting a corner — or resizing a polygon — inserted or removed vertices and silently re-pointed every later constraint/dimension at the wrong vertex. The `.rcam` format gains an optional parallel `vertexIds` array on polylines (additive — files without it default each id to its index, so older files and keys load unchanged); documented in the [authoring guide](docs/rcam-format-v2.md) and [schema](public/schema/rcam-v2.schema.json).
- **Privacy: session replay is now its own opt-in.** Session replay captures the pixels of your on-screen drawing (the geometry lives in a `<canvas>` that DOM-only replay can't see), which the single "Allow analytics" consent never disclosed. Replay is now gated behind a separate, unchecked-by-default checkbox in the consent banner and a distinct localStorage key (`rapidcam_analytics_replay_consent`); allowing usage analytics no longer enables canvas recording. The README privacy section is corrected to match.
- **CAM: Optional leaner V-carve toolpaths** — a v-carve op gains a **hop clearance** (`vHopClearance`): set it above 0 and, within a carved region, the bit hops between contours at that low height above the stock surface instead of fully retracting to safe-Z every time — cutting the dozens of full-height retracts between the concentric peel rings of text and shapes. It defaults to **0 (off → retract to safe-Z)**, the safe choice: a low hop only clears the stock it travels over, not a hold-down clamp or fixture standing above the stock inside the carve. The first approach and final park always use safe-Z.

### Added
- **Engrave images can be flipped / mirrored.** Selecting an image and using **Flip H** / **Flip V** (Transform section) now mirrors it — previously flip was a silent no-op on images. The mirror is baked into the sampled dot grid, so it's honoured identically in the laser engrave, the mill relief, and both previews (not just the on-canvas drawing). Mirroring an engrave is common — e.g. cutting the reverse side, or correcting a mirrored source. New `.rcam` `image.flipX` / `flipY` booleans (additive, default false) — [authoring guide](docs/rcam-format-v2.md) / [schema](public/schema/rcam-v2.schema.json).
- **Engrave images can be rotated.** Placing an image for a laser engrave or a mill relief no longer forces it upright — rotate it like any other entity and the toolpath follows. The scan pattern is computed in the image's own frame and each point is lifted through the rotation, so the beam/bit sweeps along the image's *tilted* rows (boustrophedon, overscan, and depth-stepdown all rotate with it); the flat laser preview and the 3-D relief preview tilt to match. Unrotated images post byte-identically to before. The `.rcam` `image.angle` field (already present) is now honoured instead of pinned to 0 — [authoring guide](docs/rcam-format-v2.md) / [schema](public/schema/rcam-v2.schema.json) updated.
- **Engrave images: exact rotation angle in Properties** — the image Properties panel gains an **Angle** field (alongside Width/Height), so you can read and set an exact rotation as well as drag the rotate handle. Replaces the old axis-aligned lockout note now that rotation is honoured.
- **Engrave images: tune brightness/contrast at import** — importing a photo for engraving now opens an **Adjust Image for Engraving** dialog with a live greyscale preview and brightness/contrast sliders (the preview is exactly what the machine reproduces — dark = stronger burn / deeper carve, white = untouched). The adjustment is baked into the stored greyscale buffer, so it feeds laser power and mill relief depth identically with no new format fields. **Reset** returns to the original tones; **Cancel** aborts the import. Re-tuning after placement means re-importing.
- **Engrave preview shows burn intensity** — the flat laser preview now shades each raster-engrave run by its beam power instead of drawing every dot the same red, so a photo engrave reads as a tonal image (darker source areas → stronger mark) and you can judge the result before cutting. Vector cut/engrave paths are unchanged (full-strength beam glow + core).
- **Job metadata on a project** — Project Settings gains a **Job** section with optional **Job**, **Revision**, and **Notes** fields. They're purely informational (no effect on geometry or toolpaths) but travel with the design: non-empty fields are written as comments at the top of the posted G-code (`; Job: …`, `; Revision: …`, `; Notes: …`) so a cut file is traceable back to its part and rev. Stored in the `.rcam` as an optional top-level `metadata` object (additive; all-blank is omitted) — documented in the [authoring guide](docs/rcam-format-v2.md) and [schema](public/schema/rcam-v2.schema.json).
- **CAM: Tabs by spacing** — profile holding tabs can now be placed **by spacing** (one roughly every *N* mm of perimeter) instead of a fixed **count**, so a bigger part automatically gets proportionally more tabs. Pick the mode in the Tabs section; the `.rcam` `tabs` object gains optional `strategy` (`"count"`|`"spacing"`) and `spacing` fields (additive — old count-based files are unchanged).
- **CAM: Greyscale relief carving (CNC mill)** — the image engrave that lasers do by modulating beam power, a mill now does by modulating **Z depth**: import an image, add an **Engrave** toolpath in a mill document, and the darkness of each pixel becomes carved depth (darkest = the cut `depth`, white = the surface) — a 2.5-D relief. It needs a **ball-nose** (the smooth-relief tool, and the default) — a V-bit is allowed but carves an engraving-like result (cone per dot) and is flagged with a note; a flat end mill is rejected. The default stepover scales with the cutter (~10% of diameter). New Cut-section controls **Relief stepover** / **dot pitch** / **Invert** / **Tone curve (gamma)** — the gamma reshapes how mid-tones map to depth so a photo doesn't read flat (`depth ∝ darkness^gamma`) — plus a live **cut-time estimate** (a relief is a long job — tens of minutes to hours — so the dialog shows ~time, rows, and passes up front). The 3-D preview renders the carved relief (showing the real tool-envelope/scallop). Depth is reached over `stepdown` passes so a small bit never plunges the whole relief at once. Reuses the `image` entity and the `rasterLineInterval`/`rasterDotPitch`/`rasterInvert`/`reliefGamma` op fields (documented in the [guide](docs/rcam-format-v2.md) / [schema](public/schema/rcam-v2.schema.json)). Roughing-then-finishing and tool-envelope-aware depth are deferred — for now it's a single finish pass, best for shallow reliefs.
- **CAM: Greyscale raster laser engraving** — **File → Import Image…** brings a photo (PNG/JPEG/…) onto the canvas as a placeable, resizable image (downscaled to ≤1000 px and stored greyscale; embedded in the `.rcam` like fonts). Add a laser **Engrave** toolpath targeting it and the head sweeps the image in horizontal scan rows, modulating beam power per dot — darker pixel = more power. The image is box-averaged to a physical dot grid, so output is bounded by the **Line interval** / **Dot pitch** you set (not the photo's megapixels) and detail finer than the beam is averaged in, not aliased. Controls: line interval, dot pitch (blank = square dots), darkest power (`Power %`) down to **Min power**, **Invert** (engrave light areas), and **Overscan** (run-up/run-down so row edges don't over-burn). Images are kept axis-aligned for now (the engrave doesn't yet honour rotation). New op fields `rasterLineInterval`/`rasterDotPitch`/`rasterMinPower`/`rasterInvert` and the `image` entity + top-level `images` array are documented in the [authoring guide](docs/rcam-format-v2.md) and [schema](public/schema/rcam-v2.schema.json).
- **CAM: V-carve flat-tip bits** — a V-bit's `tipDiameter` (the small flat at the point) is now folded into the carve depth: the tip flat rides the stock surface, so material within the flat radius of a wall stays at the surface and `depth(r) = max(0, r − tipDiameter/2) / tan(½·vAngle)`. Sharp bits (`tipDiameter` 0) are unchanged. Applies to both the posted G-code and the 3D preview, and a tool-library V-bit's flat now flows through to the operation.
- **Help → Privacy & Analytics dialog** — view and change both consents (usage analytics and session replay) at any time, not just on first visit. Turning a consent off applies immediately (opts out of capture and stops any active recording); Do Not Track is reflected and locks the controls.
- **CAM: Laser output** — set the machine type to **laser** (Settings → Machine type) to post fixed-Z beam G-code instead of spindle/Z toolpaths. Supports vector **cut** (profile, with optional `kerfWidth` compensation), vector **engrave** (centreline), and **area-fill engrave** (`laserFill` floods closed shapes with scan lines at `laserFillSpacing`, with letter counters left clear). Beam control uses `laserPower` (0–100 %) scaled to an `S` word and `laserPasses` repeats in place of stepdown; `G0` travels keep the beam off. Reuses the existing XY geometry (kerf offset, arc-fitting, text outlines, region grouping). The `.rcam` format gains a top-level `machineKind` (`"mill"` | `"laser"`, default `"mill"`) and the operation fields `laserPower`/`laserPasses`/`kerfWidth`/`laserFill`/`laserFillSpacing` (documented in the [authoring guide](docs/rcam-format-v2.md) and [schema](public/schema/rcam-v2.schema.json)).
- **CAM: Selectable laser post-processors** — each laser controller is a separate, editable file under `src/cam/laserposts/`: GRBL/FluidNC (`M4` dynamic, default), GRBL/FluidNC (`M3` constant), Marlin (`M3`, 0–255), Smoothieware (inline `S` 0–1 per cut move), and LinuxCNC (PWM spindle). The generator drives them through one `LaserPost` interface (program start, beam on/off, power encoding, modal-vs-inline power). The New Project and Machine Settings dialogs swap the post-processor dropdown between mill posts and laser controllers by machine type. Stored in `postProcessor`; legacy laser files (`"grbl"`) map to the GRBL dynamic head.
- **CAM: Flat laser preview** — laser documents draw the actual beam cut paths as a glowing overlay on the 2D canvas (the laser analogue of the mill's 3D stock preview); the View-menu toggle relabels to **Laser Preview**. The preview and the G-code share one geometry pass, so it shows exactly what will cut.
- **New Project: machine type** — the New Project dialog gains a **Machine type** (CNC Mill/Router | Laser) selector that sets `machineKind` up front; choosing Laser swaps the controller list to the laser posts and grays out the mill-only options (tool changer, coolant, Z-origin).
- **CAM: Laser air assist** — a per-op `airAssist` toggle emits the post-processor's air command (`M8`/`M9` by default, overridable per controller), turned on before the first op that requests it, held across consecutive ops that do, and off otherwise and at program end.
- **CAM: Laser fill overscan** — `laserOverscan` runs the head past each fill scan line's ends with the beam off (explicit `S0`/`S<power>` run-up/run-down), so it's already at full speed when the beam fires — preventing darker over-burned edges, especially at constant power. 0 = off.
- **Laser UI gating** — in a laser document the toolpath dialog offers only Cut/Engrave (hiding tool, cut, tabs, and lead sections), and the "Manage Tools" button is hidden (tools are a milling concept).
- **CAM: Laser material test** — a "Material Test" generator (shown in the toolpath panel in laser mode) drops in a grid of squares that sweep **power** (rows) against **speed** (columns), with engraved axis labels, so you can dial in settings for a new material. Two modes: **Engrave** fills each square (find the cleanest mark), **Cut** traces each square's outline at a chosen pass count (find the minimum that cuts through — cells that do drop out). Each cell is its own op carrying its power/feed; the geometry is grouped for easy moving/deletion.

---

## [1.0.0] — 2026-06-21

### Added
- **`.rcam` v2 format** — a published [JSON Schema](public/schema/rcam-v2.schema.json) and [authoring guide](docs/rcam-format-v2.md) document the file format (entity point-key vocabularies, constraint/dimension semantics, CAM operations). A drift-guard test validates every bundled example against the schema. Lets external tools and AIs author `.rcam` files reliably. v2 drops transient editor/selection state from the file (a `.rcam` describes a design, not a session) and **embeds the fonts** used by text entities so a saved job reproduces its glyph outlines — and toolpaths — on any machine. Version-1 files open and are upgraded automatically.
- **DOF-based entity colouring** — entities are coloured blue (under-defined) or their normal colour (fully defined) after each solve. Over-constrained / conflicting sketches are highlighted red. Analysis uses RREF null-space decomposition so that mutual dependencies between entities are handled correctly.
- **Driven (reference) dimension UI** — non-driving dimensions now display their value in parentheses `(50.00 mm)` in a muted colour, matching the SolidWorks / FreeCAD convention.
- **Chamfer tool** — trims two meeting line ends by a user-typed distance and inserts a straight bevel line with coincident constraints at both ends. Mirrors the fillet tool workflow.
- **Over-constrained feedback** — extends the existing status-bar warning with per-entity red colouring when the solver fails to converge.
- **Slot tool** (`U`) — two-click slot geometry with arc caps and parallel sides, fully constrained by coincident and equal-radius constraints.
- **Polygon tool** (`N`) — regular polygon with configurable side count (`[` / `]`); produces a closed polyline.
- **Linear Pattern** — parametric array of geometry in an X/Y grid; spacing fields accept variable expressions.
- **Circular Pattern** — parametric array around a centre point with configurable count and total angle.
- **Text entity system** — full OpenType font support; double-click any text entity to edit in place.
- **CAM: Pocket clearing** — adaptive contour-parallel clearing (default; concentric offset loops that wrap islands with no per-row lifting and ramped entry) or classic zig-zag raster, selectable per operation; both respect islands and flood-fill region picking.
- **CAM: Line-type constraints on polyline segments** — apply horizontal/vertical/parallel/perpendicular/collinear/equal/angle/tangent/point-on-line to an individual polyline segment (click it in the select tool) without exploding the polyline.
- **CAM: Engrave arcs** — standalone arcs now produce real `G2`/`G3` toolpaths; profile/pocket of an open arc/line/bezier emits an explanatory `; NOTE:` instead of silently dropping it.
- **CAM: Lead-in / lead-out arcs** — tangential entry/exit for profile cuts.
- **CAM: Tabs / bridges** — automatic tab insertion to hold parts during cutting.
- **CAM: Tool Library Manager** — named tool definitions with diameter, flute count, feed/speed presets.
- **CAM: WebGL toolpath preview** — 3D preview of generated cut paths.
- **CAM: Finishing pass** — optional per-operation finishing pass (profile + pocket) leaves a thin radial allowance (`finishAllowance`, default 0.2 mm) on the walls during stepdown roughing and removes it in a final full-depth wall lap, cleaning the ridges left between depth levels.
- **CAM: Drill pecking** — optional `peckDepth` drills holes in increments with full retract between pecks (G83-style) to clear chips.
- **CAM: Coolant** — per-operation coolant (off / mist `M7` / flood `M8`, `M9` off), gated behind a machine-wide "has coolant" capability so non-coolant machines are never prompted.
- **CAM: End-of-program park** — optional `endPosition` rapids the tool to a work-coordinate position (e.g. 0,0) at safe Z before `M30`.
- **CAM: Export selected toolpaths** — tick a subset of toolpaths and export them to a single G-code file (e.g. all the operations that share a tool).
- **CAM: Chamfer (V-bevel) operation** — bevels an edge with a V-bit by specifying the bevel **width**; the plunge depth is derived from the bit angle (`depth = width / tan(½·vAngle)`), with a live depth/angle readout. `chamferSide` (`on`/`outside`/`inside`) places the bevel relative to the edge. Optional **Sharpen corners** pulls the tip up into each sharp inside corner (tapering the bevel to the surface at the vertex) so corners come to a crisp point instead of a rounded fillet. Targets closed contours (pocket boundaries, profiles) and open edges; mirrored in the 3D preview. Designed for Shaker-style pocket chamfers.
- **CAM: V-carving** — variable-depth carving with a V-bit. The cut depth tracks each point's distance from the region wall (offset-peeling), so strokes taper to a sharp medial-axis spine and bottom out flat once they reach the set max depth. Carves text (letter counters are recognised as holes), directly-selected closed shapes, and **flood-fill-picked regions with islands**; the radial pass pitch (`vStep`) sets floor smoothness. Mirrored in the 3D preview.
- **Toolpath dialog placement** — the Add/Edit Toolpath dialog opens on the right side of the screen and remembers its last dragged position across sessions.
- **Privacy-respecting analytics** — usage analytics are sent only after explicit consent (banner), Do-Not-Track is honoured, and nothing is captured otherwise.
- **SVG export improvements** — exports clean paths with layer colour preservation.

### Changed
- Test suite unified under Vitest (`npm test`) and run in CI; three known solver drag-drift cases are documented as expected failures.
- CamBar's monolithic `openDialog` split into focused section builders; pure CAM helpers extracted to `camBarHelpers.ts`.
- **CAM: Profile lead entry point** — when a lead-in/out is configured, profiles now anchor the lead (and plunge) at the **midpoint of the longest edge** instead of a corner, for a gentler entry and a witness mark on a flat run. Plain profiles with no lead are unchanged (still start at the natural corner).
- **CAM: Circular pockets** now clear with smooth concentric `G2` arcs and a true **helical (`G2`+Z) entry**, replacing the old straight-plunge raster — smoother walls and a gentler descent.
- **CAM: 3D preview fidelity** — the stock simulation now mirrors lead-in/out moves (and the mid-side start), so the preview matches the generated G-code; tabs were already shown. Machine configuration (post-processor, tool changer, coolant capability, custom start/end G-code) is consolidated into a single top-bar **Settings** dialog instead of being split across panels.
- **CAM: Profile arc-fitting** — tool-compensated profiles now post curved runs as smooth `G2`/`G3` arcs instead of many short `G1` facets (fitted within a 0.05 mm tolerance; swept-angle capped so a circle splits into a few well-conditioned arcs). Straight-edged profiles are byte-identical to before.

### Fixed
- Constraint solver: under-constrained geometry no longer rotates unexpectedly when a driving dimension value is changed. Non-pinned DOFs are always anchored (Tikhonov regularisation, weight 1e-3) so the solver picks the minimum-displacement solution in all situations, not just during drag.
- **Pocket region picking** now recognises closed outlines made of mixed curves (lines + arcs/beziers), e.g. a rectangle with a filleted corner — previously such shapes couldn't be hovered or picked.
- **Pocket offset direction** is now winding-independent — a clockwise outline no longer inverts inside/outside.
- **Pocket pass ordering** — each depth level is fully cleared (rough then finish walls) before descending, instead of roughing all depths then re-cutting shallow walls.
- Tangent-to-arc constraints whose contact point falls outside the arc's sweep now raise a non-blocking warning.
- Contiguous-chain selection no longer mistakes a line's midpoint for an endpoint, so chained line segments link correctly.

---

## [0.1.0] — 2026-06-03

### Added
- Initial parametric 2D CAD editor with Levenberg-Marquardt constraint solver.
- Drawing tools: Line, Rectangle, Circle, Arc, Polyline, Bezier, Offset, Fillet, Trim, Mirror, Rotate, Scale.
- Geometric constraints: Coincident, Horizontal, Vertical, Parallel, Perpendicular, Equal, Fixed, Tangent, Point-on-entity, Concentric, Angle, Symmetric, Midpoint, Collinear.
- Driving dimensions with variable expressions.
- Named variables panel.
- Layered document with show/hide.
- Snapshot-based undo / redo.
- SVG import / export.
- Native `.rapidcam` JSON project format.
- CAM: Profile cut with G-code output (GRBL and LinuxCNC post-processors).
- Dark-theme canvas UI built with TypeScript and Vite.
