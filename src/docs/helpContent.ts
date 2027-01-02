/**
 * Structured content dataset for the RapidCAM in-app Help & Documentation Viewer.
 * Contains comprehensive guides for CAD drafting, geometric constraints, CAM strategies,
 * tool library, laser engraving, feeds & speeds, post-processors, 3D simulation, and CNC control.
 */

import { CUT_SOURCE, MATERIAL_NAME_EN, NEAREST_SIZE, PUBLISHED_CUTS } from "../cam/materials";
import { toolReferenceRows } from "../tools/shortcuts";

export interface HelpCallout {
  type: "tip" | "note" | "warning" | "best-practice";
  title?: string;
  text: string;
}

export interface HelpTable {
  headers: string[];
  rows: string[][];
}

export interface HelpCodeSnippet {
  title?: string;
  code: string;
}

export interface HelpSection {
  heading: string;
  body: string;
  tips?: string[];
  callout?: HelpCallout;
  table?: HelpTable;
  codeSnippet?: HelpCodeSnippet;
}

export interface HelpTopic {
  id: string;
  title: string;
  category:
    | "Getting Started"
    | "2D Drafting"
    | "Constraints"
    | "CAM & Toolpaths"
    | "Laser Machining"
    | "Tool Library & Speeds"
    | "Post-Processors & G-Code"
    | "Simulation & CNC"
    | "Files & Version Control"
    | "Plugins"
    | "Shortcuts";
  summary: string;
  keywords: string[];
  sections: HelpSection[];
}

export const HELP_TOPICS: HelpTopic[] = [
  // ==========================================
  // 1. GETTING STARTED
  // ==========================================
  {
    id: "getting-started",
    title: "Getting Started & Interface Overview",
    category: "Getting Started",
    summary:
      "Welcome to RapidCAM — a modern parametric 2D CAD/CAM environment designed for CNC routers, mills, laser cutters, and engravers.",
    keywords: [
      "getting started",
      "welcome",
      "interface",
      "overview",
      "pan",
      "zoom",
      "canvas",
      "panels",
      "workflow",
    ],
    sections: [
      {
        heading: "Welcome to RapidCAM",
        body: "RapidCAM brings parametric sketch modeling, 2D vector CAD, geometric constraint solving, and multi-operation CAM toolpath generation directly into a responsive, high-performance interface. From rough concept to finished G-code, your entire workflow stays synchronized in real time.",
        callout: {
          type: "tip",
          title: "Core Workflow at a Glance",
          text: "1. Draft 2D Vector Geometry → 2. Apply Geometric Constraints & Driving Dimensions → 3. Assign CAM Toolpaths (Profile, Pocket, Drill, V-Carve, Laser) → 4. Look at the Cuts & Simulate → 5. Export the G-Code, connect directly over USB / Web Serial, or send to gSender, ncSender or GEditor.",
        },
      },
      {
        heading: "Viewport Navigation & Mouse Controls",
        body: "Seamlessly navigate the 2D design workspace using intuitive mouse gestures and keyboard shortcuts:",
        tips: [
          "Pan Canvas: Hold (Space + Left Click Drag), drag with the (Middle Mouse Button), or scroll with two fingers on a touchpad. (Shift + Mouse Wheel) pans sideways.",
          "Zoom: Roll the (Mouse Scroll Wheel), or pinch on a touchpad (Ctrl + two-finger scroll works too). RapidCAM zooms directly toward your cursor position.",
          "Select Objects: Left-click on any line, arc, or shape. Hold (Shift) while clicking or dragging a marquee box to multi-select.",
          "Deselect / Cancel Action: Press (Escape) or click on empty canvas space.",
          "Fit View: View menu → Fit View, or right-click the canvas → Fit View, to auto-center and frame all geometry. (There is no single-key shortcut — F is the Fillet tool.)",
        ],
      },
      {
        heading: "Seeing the Cuts in the Drawing",
        body: "The Show cuts slider, in the bar under the drawing, brings in the material under your lines, with the cuts your toolpaths make in it. At 0% there is only the drawing. At 100% there is only the finished part, plus whatever you have selected.",
        tips: [
          "Show or hide: press (Y) to go between 0% and your last setting.",
          "Above 70% the lines give way to the finished part. When you pick a drawing tool, insert or paste something, the slider comes down to 25% so that you can see your lines, and stays there until you move it.",
          "Where you leave the slider is saved with the design, the next time you save it.",
          "Turn the view: drag with the (Right Mouse Button), or with (Shift + Middle Mouse Button). The drawing and the material turn together, so you can see how deep each cut is. Dragging the small X Y Z axes beside the slider does the same, and with the axes in focus so do the arrow keys.",
          "Back to the top view: click the X Y Z axes. Click them again to return to the angle you had.",
          "You can still select, pan and zoom while the view is turned. Dimensions and constraint marks are hidden, because they can't be read at an angle, and so is the grid.",
          "When you pick a drawing tool, the view turns back to the top view. If you would rather it stayed where it is, untick View menu → Top View When Drawing.",
          "Simulate, beside the slider, plays the cutting. See 3D View & Simulation in this guide.",
          "A two-sided job has a button for each face. Side B turns the part over, as you will on the machine.",
          "Round stock is drawn unrolled. When you turn the view, it rolls up into the bar, and you can drag with the left button too. Turn back to the top view to draw or select.",
        ],
      },
      {
        heading: "Workspace Layout & Panels",
        body: "The RapidCAM interface is organized into dedicated functional zones to maximize drafting and machining efficiency:",
        tips: [
          "Top Menu Bar: Access project management (File), editing operations (Edit), viewport toggles (View), vector generator wizards (Insert), and documentation (Help).",
          "Tool Palette (Left Rail): Quick access to CAD drawing primitives (Line, Rect, Circle, Arc, Polyline, Bezier, Polygon, Slot, Text, Dimension, Measure, Fillet, Trim, Extend, Offset, Mirror, Rotate, Scale).",
          "Design Tree (under Properties): your parts, the layers, and the dimensions and constraints. Click a folder's arrow to see what is in it. The button at the top of the tool palette (Ctrl+B) moves the tree to the left of the drawing with its folders open; press it again to put it back.",
          "Layers are in the Design Tree. Click a layer's name, or its dot, to draw on it. Click its colour to change it, and double-click its name to rename it. The ⋯ button has the rest: move the selection here, select everything on the layer, mark it as workholding (clamps and keep-outs), delete it. On a laser each layer also has a beam button, for its own power and speed.",
          "Properties Panel (Right Sidebar): Real-time parameter inspector for selected entities, driving dimensions, constraint overrides, and the layer a shape is on. Click the title of a group, such as Rectangle or Transform, to fold it; it stays folded until you open it again.",
          "Toolpaths Tab (Right Sidebar): Configure stock dimensions, create toolpath operations (Profile, Pocket, V-Carve, Drill, Laser), manage the Tool Library, and export G-Code. Each toolpath in the list shows its tool, how deep it cuts and its estimated time; its badge has the colour of its path on the drawing. Click one to bring its path forward and change its tool, depth, stepdown or feed right under the list; hold Ctrl or Shift to pick several, and what you type goes to all of them. Type Through as the depth to cut all the way through the stock. Make the column wide and every row has these boxes of its own. Double-click a toolpath to edit all of it in the same panel, drag it to change the order. Its buttons show when you point at it. Generate G-code stays at the bottom, however long the list is.",
          "Make the right-hand column wider: Drag its left edge. Double-click the edge to reset it.",
          "Move a panel (Properties, Variables, Design Tree, Project Settings, Toolpaths): Drag it by its title out over the drawing and it floats there; drop it on the left edge of the drawing, or on the right-hand column, and it docks. The two-squares button in its title offers the same places. A panel you moved out stays in view on both the Design and Toolpaths tabs, and the arrow button beside it puts it back. A tab with no panels left is hidden until one comes back, and so is the whole column when both are empty. The places are remembered on this computer.",
        ],
      },
    ],
  },

  // ==========================================
  // 2. 2D DRAFTING PRIMITIVES
  // ==========================================
  {
    id: "2d-drafting",
    title: "2D Drawing Primitives",
    category: "2D Drafting",
    summary:
      "Comprehensive guide to drawing lines, polylines, circles, arcs, beziers, slots, polygons, and text.",
    keywords: [
      "line",
      "polyline",
      "rectangle",
      "circle",
      "arc",
      "bezier",
      "spline",
      "polygon",
      "slot",
      "text",
      "font",
      "truetype",
      "primitives",
    ],
    sections: [
      {
        heading: "CAD Drawing Tools Roster",
        body: "Select any tool from the left palette or tap its single-key shortcut to begin drawing on the active grid:",
        tips: [
          "Select Tool (V / Esc): Pick, move, stretch, or multi-select geometry. Drag vertices to dynamically solve constraints.",
          "Line Tool (L): Click start point, then click end point — or, after the first click, type an exact length and angle instead of clicking (Type to Draw). Either field alone works: a length keeps the direction you are pointing, an angle keeps the distance. Hold (Shift) to lock horizontal or vertical.",
          "Polyline Tool (P): Draw a connected chain of straight segments. Click each vertex, or type an exact length and angle for each one (Type to Draw). Click the first vertex again to close the loop; (Enter) or double-click finishes it open; (Backspace) steps back a vertex; (Esc) discards it.",
          "Rectangle Tool (R): Click first corner, then drag or click the opposite corner — or type an exact width and height (Type to Draw). Hold (Alt) to draw from the centre instead of a corner.",
          "Circle Tool (C): Click the centre and drag outward to define the radius, or type an exact diameter (Type to Draw).",
          "Arc Tool (A): Click Center → Start → End. Type an exact arc length instead of clicking the end, and press (Tab) to flip the arc's direction.",
          "Bezier Curve Tool (B): Create smooth cubic Bezier splines. Click the start and end anchors — or type the chord's exact length and angle — then click the two tangent control handles. The handles are mouse-only: a control arm has no dimension to type.",
          "Pen Tool (H): Draw a curve with JOINTS — a chain of Bezier segments in one object, where the Bezier tool draws a single cubic. Click for a corner node; click and DRAG to pull a smooth node's handles out as you place it, the way a pen tool works in a vector editor — hold (Shift) to keep the handles on a 45° step; hold (Alt) to break the pair and place only the forward handle, or Alt-click an already-placed node to turn it from a corner into a smooth joint and back. Click the first node again to close the shape; (Enter) or double-click finishes it open; (Backspace) steps back a node; (Esc) discards it. Afterwards, select it and drag any node to move it or any round handle to re-shape the curve — a smooth node keeps its two handles in line, so the curve stays smooth through the joint. The Properties panel's Smooth joints tick rounds off a whole chain you drew with plain clicks, and clearing it puts every corner back. Type an exact length and angle for a node instead of clicking it (Type to Draw).",
          "Slot Tool (U): Create elongated obround slots. Click two centre points, then drag the width out or type it exactly.",
          "Polygon Tool (N): Generate regular polygons (triangles, pentagons, hexagons, octagons, etc.). Type the side count and an exact diameter — measured across the flats, the machinist convention — or click the centre then a vertex.",
          "Ellipse Tool (W): Click the centre, then drag out both axes — the rubber-band box shows the ellipse you will get — or type the two diameters. It is a real ellipse, not a many-sided polygon: Rx, Ry and its angle stay editable afterwards and survive a save, and it cuts as a smooth curve.",
          "Spline Tool (J): Draw a curve that passes exactly THROUGH the points you click, rather than one you shape by hand. This is the tool for when you already have the numbers — coordinates measured off a part, a table of offsets from a plan, points traced from a scan — where nudging handles until it looks close is not good enough. It is what a draughtsman's bendy wooden spline did, which is where the name comes from. Click each point (or type an exact X/Y for it); (Enter) or double-click finishes, clicking the first point closes the shape, (Backspace) steps back, (Esc) discards. Afterwards, drag any point and the whole curve re-fairs itself to keep passing through them all — there are no handles to grab, which is the difference from the Pen tool.",
          "Point Tool (G): Drop a single reference point — a drill centre, a datum, something to dimension from. It snaps and constrains like any other geometry, so a point placed on a line's body or a circle's rim is held there. The tool stays armed, so a row of hole centres is a row of clicks; type an exact X/Y instead if you have the numbers. Points are reference geometry and are not cut.",
          "Text Tool: Click where you want the text, then enter it and pick the font in the dialog that opens. Press Enter for a new line: a block can be several rows, aligned left, centred or right, with the row pitch set as a multiple of the text height. The anchor you clicked holds the first row — its left end, its centre or its right end, following the alignment — the glyphs preview live on the canvas. Any outline font (TrueType, OpenType or WOFF) works: Roboto ships with the app; add more from a file on your computer or from the web.",
        ],
      },
      {
        heading: "Where Fonts Come From",
        body: "Text is cut from the glyph outlines of a real font, so every character becomes closed contours the toolpaths can follow. Roboto Regular and Bold ship with the app. Beyond those, load a .ttf, .otf or .woff from your computer, or use \"Add a font from the web…\" to search Google's families and download one. Either way the font is saved inside the .rcam project, so the design still cuts on a machine with no internet — unless the font's own license forbids embedding, which RapidCAM will tell you at the time.",
        callout: {
          type: "best-practice",
          title: "Text for CNC Machining",
          text: "Outline fonts give each stroke two edges, so an Engrave toolpath traces both sides of every letter. For sign lettering, V-Carve the text instead — the bit's angle produces the tapered serif look from the same outlines — or Pocket it to clear the interior.",
        },
      },
      {
        heading: "Construction Geometry & Snapping",
        body: "Any drawn entity can be converted to non-machining construction geometry by selecting it and pressing (X). Construction lines are drawn dashed and act as geometric reference guides for constraints without generating toolpaths.",
        tips: [
          "Grid Snapping: Automatically snaps cursor to defined grid intervals.",
          "Endpoint & Midpoint Snapping: Snaps to vertices and exact mid-lengths of lines and arcs.",
          "Center & Quadrant Snapping: Snaps to circle/arc centers and 0°, 90°, 180°, 270° cardinal points.",
          "Intersection Snapping: Snaps to exact intersections between intersecting entities.",
          "Nearest Snapping: With no exact point nearby, snaps to the closest point anywhere along whatever is under the cursor — a line, a rectangle or stock edge, a polyline segment, a circle or arc rim, or a bezier. Landing on a straight edge this way also constrains the point to it.",
          // Cardinal only. This line used to promise 45° and 135° too, which
          // `orthoSnap` has never done — it picks whichever of the two axes the
          // cursor is nearer, so a cursor at 45° collapses to horizontal (#242).
          // For an exact 45°, type the angle: the Line and Polyline tools both
          // take one through Type to Draw, which is the sentence below.
          "Straight lines: With the Line and Polyline tools, an end that is nearly level with the start, or nearly straight above or below it, snaps exactly there. An H or a V on the line shows that it will stay level or upright. Ending on an edge works too: the line stays straight, and its end stays on that edge. For a line that is meant to slope a little, hold (Ctrl) or type the angle. Pull a corner of the outline later, and its level and upright lines stay so.",
          "Orthogonal Snap: Hold (Shift) while drawing lines to snap to horizontal or vertical. For any other exact angle, type it instead — see Type to Draw.",
        ],
      },
    ],
  },

  // ==========================================
  // 3. 2D MODIFICATION & TRANSFORMATION
  // ==========================================
  {
    id: "cad-modifications",
    title: "Modification, Transform & Vector Editing",
    category: "2D Drafting",
    summary:
      "Master trimming, fillets, chamfers, finger joints, offsets, mirrors, rotational arrays, scaling, joining, and exploding vector paths.",
    keywords: [
      "fillet",
      "chamfer",
      "finger joint",
      "box joint",
      "dog-bone",
      "trim",
      "extend",
      "offset",
      "mirror",
      "rotate",
      "scale",
      "align",
      "stock",
      "fit",
      "center",
      "join",
      "explode",
      "trace",
      "photo",
      "picture",
      "image",
      "outline",
      "tool insert",
      "measure",
      "dimension",
      "block",
      "group",
      "rigid",
      "freeze",
      "joint clearance",
      "fit test",
      "coupon",
      "tight joint",
      "loose joint",
    ],
    sections: [
      {
        heading: "Vector Modification Tools",
        body: "Shape, trim, and prepare your vector contours for optimal machining:",
        tips: [
          "Fillet Tool (F): Click a corner to round it — two lines that meet, or a corner of a rectangle or polyline. Drag away from it to size by eye, or click and type an exact radius. Shift rounds every corner of the shape at once. On a rectangle or polyline the radius is a property you can edit or clear afterwards, not a cut, and each corner keeps its own treatment — a bevel on one and a round on the next is one shape.",
          "Chamfer Tool: Bevel a corner by a symmetric distance — the same setback along both legs. Drag away from it to size by eye, or click and type an exact distance. As with Fillet, a rectangle or polyline keeps the bevel as an editable property, and bevelling one corner leaves the others as they were.",
          "Trim Tool (T): Click any segment or curve to trim it back to the nearest intersecting boundary.",
          "Extend Tool (E): Click near the endpoint of a line or arc to extend it until it reaches the next boundary edge.",
          "Offset Tool (O): Click an entity, then click the side you want, to place a parallel copy — or type an exact distance and let the side follow your cursor. The distance is shown beside the pointer as you go. Works on lines, arcs, circles, rectangles and polylines, open or closed. A rounded or bevelled rectangle keeps its corners, and they come out the same distance away as its edges. Hold Shift to offset a whole closed chain — a shape drawn as several pieces joined end to end, such as a box of four lines or one whose corners were rounded into arcs — as a single ring.",
          "Mirror Tool (M): Select entities, then click two points on the canvas to define a reflection axis line.",
          "Rotate Tool (Q): Select entities, then drag to rotate them about the pivot. For an exact angle, add an angle dimension or drive the entity's Angle field from the properties panel.",
          "Scale Tool (S): Select entities and drag to resize them uniformly about a reference point. For a non-uniform stretch, use the Select tool's transform box handles instead.",
          "Finger Joint Tool: Join two panels of a box. Draw the panels at their finished outside sizes as rectangles or closed polylines, then click the edge that gets the fingers and the edge of the other panel it joins, which gets the slots. Both edges must be the same length. The joint stays live: move or resize the panels and the fingers follow, and if the two edges stop being the same length it draws plain edges and pre-flight says why. The form sets the finger, gap and border widths, the allowance (clearance: half comes off each finger, half goes onto each slot; the Joint clearance in Project Settings unless you untick it), the depth (the material thickness unless you untick it) and the corner relief, a dog-bone or T-bone so square fingers seat in the round corners a cutter leaves. The form changes the selected joints; with none selected, its settings are for the next joint you make. A drawing's only joint is selected when you open the tool. Click a joint's edge to select it (Shift+click for more, Esc to let go); drag its handles to set the widths, and click the arrow on either side to flip which side of the line is kept. Right-click for Swap Sides, Reverse Direction, Select All, Copy Settings to All Selected, Bake (turn the joints into plain polylines that no longer follow edits; baking one joint bakes every panel joined to it) and Remove. Cut out these parts, in the form, adds the toolpath that cuts out the parts of the selected joints: an outside profile through the material, with tabs, and with the end mill from your library that fits the joints. It is an ordinary toolpath, so change its bit, feeds or tabs as you like; when you change the joint, the toolpath cuts the new shape. Make it after the holes and pockets in those parts, because it goes at the end of the list and the parts come loose there. A laser has no such button: it cuts by layer. Where two joints meet at a corner, make border + gap at least the material thickness or the fingers collide; pre-flight warns.",
          "Placing a drawing on the stock: an imported DXF lands wherever the program that drew it put it, which may be beside your blank (RapidCAM tells you when it missed). Select it, right-click, and choose Center on Stock to move it onto the blank unchanged, or Fit to Stock to scale it up or down to fill the blank with a 10mm (½ in) margin. For an edge, open the Properties panel's Transform section: Align to Stock has buttons that move the selection to the stock's left, right, top or bottom edge or its centre line, plus Fit & Center with a margin you set. All of these measure from the stock blank, not the sheet around it.",
        ],
      },
      {
        heading: "Path Joining & Exploding",
        body: "Toolpaths (especially Profile and Pocket) require closed, continuous vector loops for proper inside/outside detection.",
        tips: [
          "Join Paths (Ctrl+J): Select multiple touching line and arc segments and merge them into a single continuous closed polyline loop.",
          "Editing a curve's points: Ctrl+click a point on a Pen or Spline curve to pick it, then right-click for Delete Point, Make Corner or Make Smooth. Right-clicking ON a selected curve also offers Add Point Here, which puts a new point exactly where you clicked, so you can add somewhere to pull before pulling it. On a Pen curve the shape does not change at all. On a Spline curve it shifts very slightly: the curve is worked out FROM its points, so adding one changes the spacing the calculation uses — the same reason moving a point re-fairs the whole curve. Make Corner and Make Smooth apply to a hand-drawn Pen curve; a Spline curve works its own joints out, so it is not offered them.",
          "Explode (Ctrl+Shift+J): Break a rectangle or polyline into its individual lines and arcs, and text into its glyph outlines — the 'convert to curves' step for editing a letterform or keeping a design cuttable without its font.",
          "Union / Subtract / Intersect: Combine two or more overlapping CLOSED shapes into one outline you can then offset, dimension or fillet. Subtract removes the shapes in front from the one behind — the shape drawn first, which is the order the Design Tree shows. The originals are kept and turned into construction geometry, so nothing you constrained or dimensioned is lost and only the result gets cut; press (X) on them to bring them back.",
          "Measure Tool (I): Measure distance, delta X/Y, angle, total perimeter, and enclosed area between any two points or contours.",
          "Dimension Tool (D): Click anywhere on two things, then click to place. What you picked decides what it measures — two points give a distance (or ΔX/ΔY, from the direction you drag out), a point and an edge give the perpendicular distance to that edge, two parallel edges give the gap between them, and two crossing edges give the angle. The value previews live as you position it.",
          "Centring: select a hole, a slot or some text together with the part it is in, and Align appears in the constraint bar, with a button for each direction and one for both. The part stays and what is in it moves to the middle, and stays there when the part changes size. For a slot, one click on any of its lines is enough.",
          "Placing by typing: select a hole or a slot in a part, and Properties lists how far it is from the part's left, right, bottom and top edges. Type 37 beside Left and it goes there; the part doesn't move. A round hole or a slot is measured to its centre (tick Measure slots to their sides for the wall a slot leaves), anything else to the side that faces the edge, and several holes picked together from the outermost one. A number just moves it. A formula, such as inset + 5, keeps it there when the variable or the part changes. The list isn't shown for a round part or one that lies at a slant.",
          "Placing by a dimension: to put a hole or a slot 30 mm from a part's edge, dimension the edge to it and type 30. The larger of the two shapes stays where it is and the other moves, each at its own size. A shape changes size only when nothing else fits, such as a slot with both of its ends dimensioned.",
          "Dimension Tool — one thing on its own: pick it, then click open space. An edge gives its own length; a full circle gives its diameter, an arc its radius. Tab cycles the alternatives — radius vs diameter, an arc's length, or a line's angle from horizontal (the X axis has nothing to click, so Tab is the only way to reach it).",
          "Moving a placed dimension: it has two grips. Drag the dimension LINE to move the whole annotation — it slides to where you drag, keeping its text where you put it. Drag the LABEL to move just the text, leaving the line where it is and drawing a leader out to it; the properties panel's Reset Text button re-centres it.",
        ],
        callout: {
          type: "note",
          title: "Closed Contours for Pockets & Profiles",
          text: "When creating a Pocket or Profile Outside toolpath, ensure your vector contour is fully closed (endpoints connected). RapidCAM's Join command (Ctrl+J) automatically detects endpoint tolerances and welds open chains.",
        },
      },
      {
        heading: "Tracing a Picture",
        body: "Drop a picture on the window, or use File → Import → Import Image…, and RapidCAM asks what it is for. Trace its outlines turns the shapes in it into closed lines you can pocket or cut out: a drawer insert from a photo of your tools, a logo, a sketch. Only the lines are added, not the picture. The other answer carves its shading as a relief, or engraves it on a laser.",
        tips: [
          "Picture width is the real width of everything in the photo, edge to edge. Lay the tools on a board you have measured, take the photo from straight above, crop it to the board, and type the board's width.",
          "Clearance adds room all round each outline, so the object drops into its pocket. Holes get smaller by the same amount, and outlines that then overlap become one.",
          "The subject is darker than the background is set for you from the edge of the picture. Change it if the outline comes out round the frame instead of the object.",
          "Move Threshold until the line sits on the edge of the object. Shadows count as dark, so even light gives the best outline.",
          "To trace a picture that is already in the drawing, select it and click Trace Outline / Silhouette… in Properties.",
        ],
      },
      {
        heading: "Parts from the Insert Menu",
        body: "Insert draws a part from a few numbers: boxes, a cabinet, a spoilboard, clamps, gears. It lands on the stock, as drawn if there is room and otherwise with its pieces in rows. If they do not all fit, a notice says how many and offers Nest, which can turn pieces and use more sheets. Some fields appear only once they matter: choose a T-track width and the dialog asks where the track runs.",
        tips: [
          "Inside or outside: every box asks which one its sizes are for, and the dialog states the other. Choose Inside when something has to fit in it.",
          "Cabinet Shelf / Dado: set Shelf heights to At heights I set to place each shelf. A height is from the side's bottom edge to the middle of the shelf, and the dado is cut about that line. The dialog lists the clear height of each opening.",
          "Shelf setback from the front makes the shelves of that cabinet shallower than its sides, to clear a door or a hinge. The slots start at the shelf's front edge, so none shows in front of it. The top and bottom keep the full depth.",
          "Spoilboard / Fixture Grid: Holes are for picks a threaded insert or a tee nut and drills the hole it needs. Makers differ, so check the packet and choose Custom size if yours asks for another.",
          "Closed Box has finger joints on every edge, lid and bottom included, and no grooves. It is the one to cut on a laser, which cannot stop part way through a board; the other boxes hold their bottom in a groove.",
          "Spoilboard T-tracks run half their width past the board's edges, so a round bit leaves square ends for the track to seat. Keep clamps clear of the ends, or set T-track ends to Stop at its edges.",
          "A spoilboard starts at the size of the stock and follows it. At full size its outline is the board's own edge, so no toolpath cuts it.",
        ],
      },
      {
        heading: "Hardware Holes",
        body: "Insert ▸ Hardware Holes draws the hole a screw, a screw-in insert or a tee nut needs. Select the part first: the holes land in its middle and stay selected, and Properties lists how far they are from each of its edges, to type over. Choose the screw and the hole size is filled in. For a screw with its head sunk in, the recess is too, as wide and as deep as a socket head cap screw needs. Draw one hole, a row or a grid: a motor's four screws are a 2 by 2 grid.",
        tips: [
          "The toolpaths come with them, with a bit from your library that fits: a Pocket for the recess, then the hole, which starts at the recess's floor. They run before the toolpath that cuts the part out. If your library has a drill of exactly the hole's size, the holes are drilled.",
          "Edit… keeps the middle where it is. Change the spacing from 31 to 47.14 mm and a motor mount's screws move out from its shaft, and new holes are added to the toolpaths.",
          "Every size can be typed over. Until you do, it follows the screw: change M3 to M5 and the hole and recess change with it.",
          "Heads and inserts differ by maker. Measure the head or check the packet, and cut one in scrap first.",
        ],
      },
      {
        heading: "Hinge and Shelf-Pin Holes",
        body: "Hardware Holes also drills a cabinet: hinge cups in a door, the holes for the hinges' plates in the cabinet's side, and rows of shelf pins. Select the door or the side first. These are measured from the part's edges, not its middle: how far in from the edge, how far the first one is from the bottom or left, and how far it is from one to the next. The part's own height fills that in, and you can type over it.",
        tips: [
          "A door and its side are drawn apart, so give both the same Hinge to hinge. If the door sits 10 mm higher than the bottom of the side, the first one on the side is 10 mm further up.",
          "The sizes are Blum's: a 35 mm cup 13 mm deep, plates 37 mm from the front edge with holes 32 mm apart. Other makers' differ, and so does how far the cup is from the edge. Check the sheet that came with your hinges.",
          "For a door set inside the cabinet, add the door's thickness to the plate's distance from the front edge.",
          "Cut a door with its back up. A cup as deep as the board is thick comes out of the front, and the dialog says so.",
          "Resize the door later and the holes stay where they were, and the export check says so. Open Edit… and press Update, and they are laid along its edges again.",
        ],
      },
      {
        heading: "Drawer Designer",
        body: "Insert ▸ Drawer Designer draws a drawer box that fits a cabinet opening. Type the opening's width, height and available depth, and the room to leave around the drawer: at each side for the slides, behind it, and above and below together. The dialog says how big the drawer comes out, inside and outside. Pick the corner joint: finger joints, rabbets in the sides that the front and back sit in, or pocket holes. The bottom drops into a groove in all four walls.",
        tips: [
          "Look up the room your slides need in the sheet that came with them. 12.7 mm at each side is where the dialog starts, not a figure for every slide.",
          "Pocket holes are not cut. You get short lines on the front and back that show where to set a pocket-hole jig. Drill on the outside faces.",
          "Rabbets are half as deep as the walls are thick, and stay so when the thickness changes. For another depth, set Rabbet to Its own depth.",
          "If the stock or a variable changes to a size no drawer can be made at, the drawer stays as it was. A notice says so, and so does the check before export.",
        ],
      },
      {
        heading: "Cross-Lap Boards",
        body: "Insert ▸ Cross-Lap Boards draws boards that cross at right angles, each slotted half way up so they slide into one another. One each way is an X stand. More make a divider for a drawer or a crate: type the size of the whole thing and how many boards run each way, and the dialog says how big each space comes out.",
        tips: [
          "The spaces are all the same size, the ones at the ends too: the boards run on past the last crossing, and the walls of the drawer close those. Make the divider a little smaller than the inside of the drawer.",
          "Slots follow the board's thickness and the project's Joint clearance, so a new thickness in Project Settings refits them.",
          "On a router the inside corners of the slots get dog-bones, or the square edge of the other board would not go all the way down. A laser leaves square corners and needs none.",
          "Boards along the length have their slots in the top edge, the others in the bottom one. Stand the first ones up and push the others down onto them.",
        ],
      },
      {
        heading: "Bolted Joint",
        body: "Insert ▸ Bolted Joint draws two boards that bolt together at a right angle and come apart again. Tabs on the upright go through slots in the base and keep it from sliding. Between them a bolt comes up through the base into a slot in the upright, where its nut sits. The slot's sides stop the nut from turning, so you tighten the bolt from below with one tool.",
        tips: [
          "Push the nut into its slot from the face of the board, then the bolt up from under the base. On a thin board the nut's corners stand out a little on both faces.",
          "Bolt length is measured under the head. The nut is placed so the bolt just comes through it, so a longer bolt leaves more wood under the nut. The dialog says when yours leaves too little.",
          "An M5 nut's slot takes a 3 mm or 4 mm bit. An M3 nut is 2.4 mm thick, which needs a bit narrower than that, so M3 is mostly for a laser.",
          "Nuts are the standard metric ones (ISO 4032). A lock nut is thicker: measure it and type its thickness.",
          "The slots follow the board's thickness and the project's Joint clearance. A bolt length stays as it is when the thickness changes. If it is then too short, a notice and the export check tell you which length to use: select a board, choose Edit… and type it.",
        ],
      },
      {
        heading: "Joint Clearance & the Fit Test Coupon",
        body: "Joint clearance, in Project Settings, is how much wider a slot is than the part that goes into it: the total, not the room at each side. Every joint RapidCAM draws follows it unless you type it its own number: the fingers of the Finger-Joint Box, the Drawer Designer, the Closed Box, the Sliding-Lid Box and the Box Joint Panel, the slots of the Cross-Lap Boards, the tab and nut slots of the Bolted Joint, the grooves the bottoms of the Drawer Designer and the Finger-Joint and Sliding-Lid boxes drop into, the dados of the Cabinet Shelf / Dado, and the Finger Joint tool. Change it and they all rebuild. It means the same on a laser once the cut has its Kerf width: the beam's own width is made up for, and only the clearance is left.",
        tips: [
          "No clearance is right for everyone: it depends on the board, the bit and the machine. Find yours with Insert ▸ Fit Test Coupon. It draws a plate with a row of slots, starting at the board's own thickness and each a step wider than the last, and a key from the same board. Cut it with the bit you cut joints with.",
          "Push the key's edge into each slot, starting at the clipped corner, which marks the tightest. The first slot it goes into by hand, without forcing, is your clearance: the dialog lists what each slot adds to the board. Type that number into Joint clearance.",
          "Loose even in the first slot, or will not go into any? Then the board is not the thickness the project says, or the bit cuts wider or narrower than its size. Measure the board with calipers in a few places, set Thickness in Project Settings, and cut the coupon again.",
          "For finger joints use Insert ▸ Finger Joint Fit Test instead. Both sides of a finger joint are cut, where the coupon's key is the uncut board, so a bit that leaves too much wood tightens a finger joint twice. It draws pairs of boards with a real joint between them, from the Smallest clearance to the Largest clearance you set, with the clearance cut into each. Give its toolpath the same bit, pass depth and finishing pass as your joints. The first pair that goes together by hand is your clearance.",
          "The coupon follows the project's thickness, so it is cut for the board you measured. It never follows the Joint clearance, the number it is there to find.",
          "A box saved by an older version may show twice the clearance it was made with: it counted the room at each side of a finger. Its fingers cut exactly as before. Rebuilt, its bottom gets a little more room in its grooves, never less.",
        ],
      },
      {
        heading: "Rigid Blocks (Solver-Aware Grouping)",
        body: "A block freezes a selection into a rigid body the solver treats as one 3-DOF transform (translate + rotate), so a large coupled sketch solves in O(#blocks) instead of O(n²).",
        tips: [
          "Make Block (Ctrl+G): freeze the selected geometry into a rigid block. Members keep their world coordinates; the block stores an origin and a rotation angle.",
          "Edit Block (Ctrl+E): temporarily unfreeze a block to edit its members; Finish Block re-freezes it, preserving its rotation.",
          "Remove from Block: extract one member back to plain geometry without unfreezing the rest.",
          "Explode Block (Ctrl+Shift+G): dissolve the block back to plain geometry in one step.",
          "Save Block to Library / Insert Block…: store a block for reuse and place it back at any origin, angle, and uniform scale.",
          "Linked instance: insert with 'Linked instance' checked so copies share one definition — edit any one and every instance updates. Right-click a linked block and choose Rename Block to rename the shared definition.",
          "Dimensioning a block: its origin, bounding-box corners and edge midpoints are snap/dimension points. A dimension from the origin to outside geometry drives the block's transform; bbox-anchored dimensions are reference-only.",
          "Nested blocks: a block can contain other blocks. Double-click a block to step inside it, and again to step into a nested child; the status bar shows the trail and everything outside dims. Escape steps back out one level.",
          "Geometry drawn while you are inside a block joins that block. Make Block inside one nests the selection as a child.",
          "Explode Block goes down ONE level: a nested block inside the exploded one is revealed as a block of its own, not flattened to geometry.",
        ],
      },
    ],
  },

  // ==========================================
  // 4. GEOMETRIC CONSTRAINTS ENGINE
  // ==========================================
  {
    id: "constraints",
    title: "Geometric Constraints & Parametric Engine",
    category: "Constraints",
    summary:
      "Lock design intent using 2D geometric rules, driving dimensions, parametric variables, and real-time solver feedback.",
    keywords: [
      "constraint",
      "parametric",
      "solver",
      "degrees of freedom",
      "dof",
      "coincident",
      "horizontal",
      "vertical",
      "parallel",
      "perpendicular",
      "equal",
      "concentric",
      "tangent",
      "midpoint",
      "collinear",
      "symmetric",
      "variables",
      "formula",
    ],
    sections: [
      {
        heading: "What are Geometric Constraints?",
        body: "Geometric constraints define mathematical relationships between points, lines, circles, and arcs. Instead of manually moving vertices when a dimension changes, constraints maintain your design intent (e.g., keeping two lines parallel, a hole centered, or two circles concentric) while the solver dynamically updates connected geometry.",
      },
      {
        heading: "Complete Constraints Roster & Canvas Badges",
        body: "RapidCAM supports 18 distinct geometric constraint types. Select the relevant entities, then click a button on the CONSTRAINTS toolbar above the canvas. The toolbar shows only the constraints that fit what you have selected, each with its name; hover a button for what it does. The table below says what each one needs. Constraints have no keyboard shortcuts, because every letter is already bound to a drawing tool. The Badge column below is the mark drawn beside the geometry on the canvas once the constraint exists; the toolbar buttons are drawn icons, not these characters:",
        table: {
          headers: ["Constraint", "Badge", "Description & Entity Requirements"],
          rows: [
            [
              "Coincident",
              "[+]",
              "Binds 2 endpoints together, or pins a point to a circle/arc center.",
            ],
            [
              "Horizontal",
              "[H]",
              "Forces a line horizontal, or aligns 2 points along the same Y level.",
            ],
            [
              "Vertical",
              "[V]",
              "Forces a line vertical, or aligns 2 points along the same X position.",
            ],
            ["Parallel", "[∥]", "Locks two lines to share the exact same slope/angle."],
            ["Perpendicular", "[⟂]", "Locks two lines to maintain a strict 90° right angle."],
            [
              "Equal",
              "[=]",
              "Enforces identical length on 2 lines, or identical radius on 2 circles/arcs.",
            ],
            ["Concentric", "[◎]", "Pins the center points of 2 or more circles/arcs together."],
            [
              "Tangent",
              "[T]",
              "Enforces smooth C1 tangential continuity between a line and circle/arc, or between 2 arcs.",
            ],
            [
              "Point on Line",
              "[—]",
              "Constrains a point to slide strictly along a line's infinite vector.",
            ],
            ["Point on Arc", "[⌒]", "Constrains a point to lie along an arc's curve perimeter."],
            ["Point on Circle", "[○]", "Constrains a point to lie along a circle's circumference."],
            ["Midpoint", "[M]", "Pins a point to the exact midpoint of a line segment."],
            [
              "Collinear",
              "[◀▶]",
              "Forces 2 or more line segments onto the same infinite straight trajectory.",
            ],
            [
              "Symmetric",
              "[↔]",
              "Mirrors 2 points symmetrically across a chosen center axis line.",
            ],
            [
              "Lock Angle",
              "[∠]",
              "Locks the exact angular opening between two intersecting lines.",
            ],
            ["Fix Point", "[⊕]", "Pins a specific point's X/Y coordinates in world space."],
            [
              "Follow Centre",
              "[⌖]",
              "Binds a child point to dynamically track an entity's center point.",
            ],
            [
              "Fix Entity",
              "[⚓]",
              "Locks an entire entity in place to prevent solver displacement.",
            ],
          ],
        },
      },
      {
        heading: "Parametric Variables & Formulas",
        body: 'Define named variables in the Variables panel with "+ Add variable". The panel is on the right, on the Design tab, under Properties; the ƒx button at the left end of the constraint bar opens it from either tab and puts the cursor in the first value. You can also make one by typing name=value into a dimension: length=100 creates the variable length and binds the dimension to it. Then drive an entire model from a few master values. Refer to a variable by its bare name — there is no prefix or sigil. Names must be valid identifiers: letters, digits and underscores, not starting with a digit.',
        codeSnippet: {
          title: "Example Parametric Variables & Formulas",
          code: "plate_width = 240\nplate_height = 120\nmaterial_thickness = 12.7mm\nhole_dia = 1/4in\nhole_margin = material_thickness * 1.5\npocket_depth = material_thickness - 3",
        },
        tips: [
          "Supported operators: + - * / and ^ (exponentiation), with parentheses for grouping. There are no functions (no sqrt/sin/min) and no modulo.",
          "A value can be a plain number, a length with units (50mm, 3.5in, 1/2in, 3 1/4in), or a formula referencing other variables. Variables may reference each other in any order — the solver resolves them in dependency order.",
          "Built-in keywords are available in any formula: `stock` (material thickness), `fit` (the joint clearance in Project Settings), `stock_width` / `stock_height` (the blank), `sheet_width` / `sheet_height` (the work area), `origin_x` / `origin_y` / `origin_z` (the WCS datum), `pi` and `e`, and `counter` / `serial` (an incrementing serial number). A rotary job offers `stock_diameter`, `stock_length`, `stock_circumference` and `stock_wall` instead of the flat width/height. A user variable with the same name overrides a built-in.",
          "A plain number is in the project's unit, on its own and in a sum: in an inch drawing `20 5/8 + 1/2` is 21 1/8 inches and `width - 3` takes off 3 inches. The inches are written into the formula, which is what you see when you open it again. This goes for every box that takes a length, and for feed rates. Counts, angles, ratios and variables set to Number stay plain numbers. A number can also carry its own unit: `width - 3mm`, `width - 1/4in`.",
          "In an inch drawing, 23 and 5/16 can be typed `23 5/16` or `23-5/16`. With spaces round the dash, `23 - 5/16` is a subtraction.",
          "Any numeric field with an ƒx badge can be driven by a formula too — click the badge to pick a variable, or type an expression straight into the field.",
          "Global propagation: updating a variable re-solves the sketch, regenerates parametric features, and re-evaluates CAM operation formulas.",
        ],
      },
      {
        heading: "Solver Health & Degrees of Freedom (DOF)",
        body: "The 2D constraint solver evaluates workspace health in real time, colour-coding each piece of geometry by how much freedom it has left. The status bar carries the whole-sketch summary — 'Fully constrained', or 'Under-constrained · N free' with the number of remaining degrees of freedom.",
        tips: [
          "Under-constrained (blue): the geometry has degrees of freedom left and can still move, turn or resize. This is the normal state while you are drafting.",
          "Fully constrained (its layer colour): every position, size and orientation is locked. Geometry drops back to the colour of its layer once nothing about it is free — that return to normal is the signal. Recommended for production parts.",
          "Over-constrained / conflict (red): redundant or contradictory constraints. Open Constraints in the Design Tree and delete one of the constraints involved.",
          "The Design Tree says the same thing per entity in words: its icon is blue for under-constrained, green for fully constrained and red for conflicting, with the state on hover.",
        ],
      },
    ],
  },

  // ==========================================
  // 5. CAM TOOLPATH GENERATION
  // ==========================================
  {
    id: "cam-toolpaths",
    title: "CAM Operations & Toolpath Strategies",
    category: "CAM & Toolpaths",
    summary:
      "In-depth guide to 2D Profile milling, pocketing strategies, V-carving, inlay, drilling, 3D holding tabs, and dogbone corner reliefs.",
    keywords: [
      "cam",
      "profile",
      "contour",
      "pocket",
      "v-carve",
      "inlay",
      "drill",
      "tabs",
      "dogbone",
      "t-bone",
      "stepdown",
      "stepover",
      "climb",
      "conventional",
      "roughing",
      "finishing",
    ],
    sections: [
      {
        heading: "Toolpath Operations Overview",
        body: "RapidCAM provides dedicated machining strategies for CNC routers, mills, and engraving machines:",
        tips: [
          "2D Profile / Contour: Cut outside a shape so the part keeps its size, inside it so a hole keeps its size, or on the line, with the tool centred on what you drew. All three follow open lines, arcs and curves too: on an open line, outside cuts along its left side and inside along its right side, looking the way the line was drawn, so one edge of the cut lands on the line. If the cut lands on the wrong side, pick the other one. Ideal for cutting parts out of stock sheets.",
          "Pocketing: Clear enclosed cavities to a specified depth using raster or offset spiral clearing paths.",
          "V-Carve (3D Engraving): Create crisp lettering and decorative carvings with variable-depth 3D toolpaths using V-groove bits (60°, 90°, 120°).",
          "V-Carve Inlay: One design carved into two boards — a pocket in board A and a mirrored plug in board B — which you saw off, flip, and glue into the pocket.",
          "Drill Operation: Plunge or peck-drill holes at the centers of selected circles or points.",
          "Drill tip through bottom: a drill ends in a point, so a hole that stops at the underside of the board is narrower there. With this on, Depth is where the hole is still full width and the point goes below it, into the spoilboard. The ⊥ stock button turns it on, and so do Insert parts and Suggest Toolpaths for holes that go through.",
          "Drag Knife: Cut vinyl, card, leather or gasket sheet with a swivel knife held in the spindle, which stays off.",
          "Laser Cut / Engrave: Power presets, kerf compensation, vector scoring, and raster image engraving.",
        ],
      },
      {
        heading: "Adding a toolpath: its type and its place",
        body: "+ Add Toolpath opens with the type your selection suggests, and puts the new toolpath where the part is still held while it cuts. Both are only a start: change the type, or drag the toolpath, as you like.",
        tips: [
          "Holes in a part (shapes with the part's outline around them, and nothing else selected) start as Profile (inside), so each hole keeps the size you drew. Round holes all of one size, up to 12 mm, start as Drill when your Tool Library has a drill of that size.",
          "Anything else starts as Profile (outside): an outline, a shape with nothing around it, or holes selected together with their outline. Open lines start as Profile (on the line), and a picture as a relief. A pocket is never guessed, because a through-hole and a pocket can be the same drawing.",
          "A new toolpath on anything inside a part goes before the toolpath that cuts that part's outline all the way through, and a note says where it went. A toolpath you edit keeps its place.",
        ],
      },
      {
        heading: "Thread: a hole a screw turns into",
        body: "Cuts a screw thread in the wall of a hole with a thread mill, a small tooth on a thin neck. The tool goes to the bottom of the hole, moves out to the wall, and goes round and up.",
        tips: [
          "Insert ▸ Threaded Hole draws the hole at the right size, on the part you have selected, and adds both toolpaths: the hole and its thread.",
          "To do it yourself, draw the hole at the size the thread needs, not the size of the screw: 5 mm for M6. The dialog shows the size for the thread you choose. Make the hole with a Drill or Profile (inside) toolpath, then add a Thread toolpath on the same circle. It has to come after the hole in the list.",
          "Make the hole deeper than the thread. The end of the tool goes up to about a millimetre below the last turn, and it does not cut there. This also holds for a hole that goes right through.",
          "Enter your own thread mill's numbers in the Tool Library: how wide the tooth is, how wide the neck behind it is, and how far down it reaches. They decide whether the tool fits, and pre-flight says so when it does not.",
          "A screw that is too tight: set Cut larger by to 0.05 mm and run the Thread toolpath again. Insert ▸ Thread Test Plate finds the right figure before you cut a part: six holes for one screw, each cut a little larger, starting at the clipped corner.",
          "The cuts in the drawing do not show a thread. They show its hole, and the toolpath lines show the way the tool goes.",
        ],
      },
      {
        heading: "Seeing your toolpaths on the drawing",
        body: "As soon as a document has toolpaths, the 2-D canvas draws each operation's cutter path in that operation's colour — the offset side, the lead-in arc, the ramps and the tabs. The paths are backplotted from the *posted* programs, not re-derived, so the line on the drawing is the line in the file you send to the machine.",
        tips: [
          "Click a toolpath in the CAM Operations Bar to bring its path forward — heavier, opaque, and the only one showing its rapid moves as dashed lines, so a drill operation shows the order it visits its holes.",
          "Hide or show the whole overlay from View ▸ Toolpaths. It is on by default; a rotary job draws no flat path, because its program wraps one axis onto the rotary and a flat walk would not be where the tool goes.",
          "A dashed path is in a different frame from the drawing: an inlay's plug board (shown while the op is selected), or a bottom-face op of a two-sided job, whose program is mirrored about the flip axis at export.",
        ],
      },
      {
        heading: "Profile Cutting & Holding Tabs",
        body: "When cutting completely through a sheet of stock material, parts will break loose and vibrate or jam the spinning cutter during the final pass. RapidCAM leaves holding tabs to keep parts anchored to the stock frame until machining completes.",
        tips: [
          "Tab Width MUST exceed the cutter diameter. Width is the span the tool rides over, and it machines half its own diameter off each end — so a 10mm tab cut with a 6mm end mill leaves 4mm standing, and a 6mm tab leaves nothing at all. The dialog shows what your width actually leaves, and pre-flight refuses a tab the tool would erase.",
          "Tab Height: measured up from the STOCK BOTTOM, not the cut floor, so a through-cut's tabs stay in real material instead of sinking into the spoilboard.",
          'Placement: evenly spaced around each contour, either N per contour ("by count") or one roughly every N mm of perimeter ("by spacing", so a bigger part gets more tabs).',
          "Tabs keep off finger joints, whether the fingers come from the Finger Joint tool, a box from the Insert menu or a drawing you opened: a tab there would have to be sanded off a face that has to fit. They go on the edges with no fingers, and there are fewer of them if those edges are too short for all. A part with fingers on every side gets its tabs on the finger ends.",
          '"Cut tabs off on a last lap": after the passes that leave the tabs, the tool goes round once more at full depth without lifting and cuts each tab away, never deeper than the stepdown at a time. With a finishing pass on, the finishing lap does it. The part comes loose on that lap, so screw it down, tape it or use a vacuum table first.',
        ],
        callout: {
          type: "tip",
          title: "Climb vs Conventional Milling",
          text: "Climb Milling (tool rotates in the direction of feed) produces superior surface finish and longer tool life on rigid CNC machines. Conventional Milling is recommended for manual machines or CNC routers with backlash.",
        },
      },
      {
        heading: "Automatic Dogbone & T-Bone Corner Relief",
        body: "Because CNC endmills are round cylinders, they cannot cut sharp internal 90° inside corners, leaving an uncut radius equal to the tool radius. This prevents square mating tenons or tabs from fitting flush in mortises and box joints.",
        callout: {
          type: "best-practice",
          title: "Corner overcut (dog-bone or T-bone)",
          text: "In the toolpath's Cut section, press Show more and set Corner overcut to Dog-bone or T-bone. The cutter then runs just far enough into each inside corner to reach the sharp corner, so a square part seats. It is offered on pockets, inside profiles and outside profiles. On an outside profile it relieves the part's own inside corners: the floor of a slot cut into the part's edge, as in a cross-lap or a tab-and-slot joint. It is not offered on Profile (on the line), which has no side for the notch to go.",
        },
      },
      {
        heading: "Checking a cut against the drawing (experimental)",
        body: "Turn this on in Machine Settings, under Experimental. When you export G-code (the whole job, one toolpath, a selection, or a flip job), RapidCAM reads the program back, simulates the cutter, and compares what it removes with the shapes you drew. The export preview lists what it finds: material the drawing keeps that would be cut, material the drawing removes that would be left uncut, and a wrong tab count, depth or cutter. It assumes a perfect machine, with no deflection, backlash or runout, so a clean result is not a guarantee. Placement errors under about half a millimetre may not show.",
        tips: [
          "Click a finding to light its shapes on the canvas.",
          "What if the stock were thicker or thinner? checks copies at 20% thicker and 20% thinner. A depth typed as a number, rather than as a formula of the stock, is the usual reason a profile stops cutting through when the stock changes.",
          "A profile whose cut stops short of the bottom of the stock is flagged as attached: the part stays held, however good the rest of the cut is.",
          "Each side of a flip job is checked against its own drawing: the bottom side against its mirrored copy. Not checked yet: laser, rotary and inlay jobs; V-bit, ball-nose and relief operations; and pockets cut from text.",
        ],
        callout: {
          type: "note",
          title: "Information, not a finding",
          text: "A profile's cut runs a little past its outline at sharp outside corners, about 0.4 times the tool radius. It only removes waste, so the check reports it as information.",
        },
      },
      {
        heading: "Facing & Surfacing",
        body: "A facing toolpath skims a surface flat. Choose what it skims: the blank, the spoilboard, or a drawn area. The blank and the spoilboard need no geometry selected — the toolpath takes its extent from the job — and it runs the cutter a full tool radius past every edge, which is what cleans up a blank that is slightly over size or out of square.",
        tips: [
          "A drawn area flattens a high spot down level with the rest of the work. Draw a shape round it, choose \"A drawn area\" under Skim, and click inside the shape. Zero Z on the work around it, then enter how far the area stands above zero; Finish level is where it ends up, and 0 is level with the zero.",
          "The cutter runs a radius past the line by default, so no lip is left where the high spot meets the rest. Tick \"Stay inside the line\" when something taller stands right beside the area. Holes in the shape are always left alone.",
          "Safe Z must clear the top of the high spot, or the pass is not posted: every move between rows travels at safe Z.",
        ],
        callout: {
          type: "warning",
          title: "Surfacing the spoilboard is its own job",
          text: "It cuts your wasteboard, with the machine empty. Take the workpiece off, check no clamp stands in the way, and zero X, Y and Z on the spoilboard itself — not on stock. RapidCAM posts a setup banner into the program and refuses to pass pre-flight if a spoilboard pass shares a program with cutting toolpaths: one Z zero cannot be right for both.",
        },
      },
      {
        heading: "Drag Knife: vinyl, card and leather",
        body: "A Drag Knife toolpath cuts thin sheet with a swivel knife (a Donek-style holder) clamped in the collet. The spindle is never switched on for it. Pick the lines to cut, open or closed, and set the blade offset from the knife's maker, the cut depth, and the feed. The blade's tip trails the centre of the holder by that offset, so RapidCAM moves the holder ahead of the tip: the tip follows your lines, and corners come out sharp instead of rounded.",
        tips: [
          "Swivel at corners sharper than: at a corner at least this sharp the knife lifts to the swivel depth and the holder circles the corner, so the blade turns to the new direction before it cuts. Gentler bends and curves are cut without stopping. 10° is a common starting point.",
          "Swivel depth: shallower than the cut, so the turn does not score the material, but still in it — the blade needs the material to turn.",
          "Load the knife with its blade pointing right (+X). The program assumes that, and from then on knows where the blade points after every cut.",
          "Each cut starts with a short lead-in so the blade is lined up before your line begins. A closed shape starts at its sharpest corner and re-cuts the end of its own outline first, which also makes sure the shape comes away cleanly where it closes. An open line starts with a slit three blade offsets long before its first point.",
          "Changing between the knife and a cutter is always a tool change, even under the same tool number, and the spindle starts again only for the cutter.",
          "The path drawn on the canvas is the holder's: it runs a blade offset past each sharp corner and arcs round it. The Show cuts slider under the drawing shows the slit the tip cuts.",
        ],
        callout: {
          type: "note",
          title: "Not yet run on a real knife",
          text: "The offset and swivel geometry are checked by simulating a trailing blade over the posted program, not on a machine. Cut a test square in scrap first, and check its corners.",
        },
      },
      {
        heading: "Pocketing Strategies: Offset, Adaptive and Raster",
        body: "Choose the clearing pattern for your pocket operations. The first two differ in how hard they work the cutter, not in the shape they leave:",
        tips: [
          "Offset (contour-parallel): concentric contours worked from the inside out, wrapping islands without lifting. Fast, but the load follows the shape of the wall — the first loop is a full-width slot in solid stock, a corner runs about 1.5× the straight-wall load, and a neck narrower than two passes is another slot.",
          "Adaptive: the same contours, with trochoidal circles wherever the cutter would otherwise be buried deeper than a straight stepover — so the load is set by the advance per circle instead of by the wall. Much kinder to small cutters and to deep passes in hard material; the path is several times longer, so it trades machine time for tool life.",
          "Raster Clearing: Scans back and forth across the pocket at a specified angle, followed by an optional perimeter cleanup pass.",
          'Rest machining: set "Rest: previous tool ⌀" to the cutter that already roughed the pocket, and this operation cuts only what that one couldn\'t reach — the corner radii it left, and any channel too narrow for it. A round pocket has nothing to leave, and the program says so rather than cutting air.',
          'A pocket exactly as wide as the bit is a slot — a ¼" dado with a ¼" end mill. Every strategy cuts it the same way: one pass down its centre line at each depth, the bit touching both walls. "Exactly" means within 0.01 mm. A bit any wider is refused, because it would cut the slot oversize. Bits usually cut a little under or over their size, so for a snug fit draw the slot at the board\'s measured thickness and pocket it with a smaller bit.',
          "Islands (a boss left standing inside the pocket): choose the area by flood fill, below, and anything enclosed inside it is left standing automatically. If you instead pick outlines yourself, a shape inside another picked outline is NOT left standing: it is cleared too, and the pre-flight check warns you.",
          'Picking areas instead of shapes: set "What to cut" to "Click inside an area (flood fill)" and click Pick, then click inside any enclosed area on the canvas — the way a paint bucket fills. The area under the cursor previews as you hover, click again to drop it, and anything sitting inside it becomes an island automatically. This is how you reach a face that is not a shape you drew: one crescent where two rectangles overlap, or the counter inside an "o". Live text works too, without exploding it to outlines first.',
          "Picked areas are parametric: they are stored by the geometry that encloses them, not by the point you clicked, so they follow a driving dimension when it moves the walls. If the enclosing geometry changes so much that the area no longer exists, that region is skipped with a NOTE in the G-code rather than cut somewhere else.",
          "Stepover Percentage: Recommended 40%–50% of tool diameter for roughing pockets in wood and plastics; 20%–40% in metals.",
        ],
      },
      {
        heading: "V-Carve & 3D Sign Making",
        body: "V-Carve varies the cut depth with the shape's own width: the bit rides shallow where opposing boundaries are close together and plunges deeper where they are far apart, so the two flanks meet in a crisp point down the middle of every stroke. That is the sign-lettering look, and no cylindrical end mill can produce it — a groove cut with one is the same width all the way down.",
        tips: [
          'Depth is the FLOOR, not the cut depth. The carve deepens on its own until it reaches Depth, and anything wider than that bottoms out on a flat floor at Depth instead of running deeper. The dialog labels the field "Flat depth" on a V-Carve for exactly this reason.',
          "Set Depth to 0 for no floor at all — every stroke runs to its own natural point, however deep that is. A new V-Carve operation starts at 3mm, so wide shapes are already floored unless you change it.",
          "Which you want depends on the geometry: closely spaced lettering reaches its point well before 3mm and never notices the floor, while a wide open shape would carve far deeper than the stock without one. Look at it with the Show cuts slider under the drawing.",
          "The floor is cleared by the V-bit itself, on rings no closer together than the V-carve pitch — there is no separate flat-endmill clearance pass. Because the bit comes to a point, that leaves a small cusp between the rings, set by the pitch and the bit angle: a finer pitch or a wider bit leaves less of it. It is invisible at lettering sizes, but for a wide floor that has to be genuinely flat, add a Pocket operation with an end mill to clear it.",
          "Start depth carves onto a floor an earlier toolpath already cleared, so lettering can sit in the bottom of a pocket without the bit cutting air on the way down. It is one of the Cut section's less-used settings, so the toolpath dialog keeps it behind that section's Show N more link until you ask for it.",
        ],
      },
      {
        heading: "V-Carve Inlay",
        body: "A V-carve inlay cuts one design into two boards from a single operation. Board A gets the pocket (a V-carve to a flat floor at the pocket depth); board B gets the plug — the same design inside a boundary, the surrounding field cleared and mirrored so the plug is the correct hand once flipped and glued. The glue gap makes the plug slightly narrower than the pocket at every depth (by the gap times the tangent of half the bit angle), leaving room for the glue; the saw allowance deepens only the male, leaving stock to saw and plane flush.",
        tips: [
          "The two boards are two separate pieces of wood, and the file describes only one of them. The pocket board's thickness is what you set as the stock; board B is yours to keep track of.",
          "Board B must be BIGGER than board A, which catches people out. The plug needs the field around the design cleared away so it stands proud, so the male toolpath is wider than the female by the inlay margin on every side. Reaching for a small offcut in the contrasting species is the natural move and the wrong one — the toolpath runs off its edge.",
          "Board B must also be at least pocket depth + saw allowance thick, or the field cut goes straight through it. The Inlay fit section states the minimum size and thickness for you as you change the numbers.",
          "Cut the pocket first, then mount board B and re-zero Z on its top face before running the plug. The two programs share nothing but the fit.",
        ],
      },
      {
        heading: "The parts list and the cut list",
        body: "The Design Tree starts with the parts in your drawing: each one's name, how many there are and the size of board it comes from. A part is a closed outline and everything inside it. You don't have to set anything up; draw or insert something and it is listed.",
        tips: [
          "Click a part to select it on the drawing, with its holes and pockets. A row that says ×3 selects all three.",
          "Double-click a part to name it. The name belongs to its outline, so copies, mirrored copies and patterns have it too. Clear the name and the part goes back to a number, or to its name from Insert.",
          "Parts from Insert arrive named: Front wall, Left side, Shelf. Edit… keeps a name you changed.",
          "Parts count as the same when their name and size match. Without a name, their holes and pockets have to match as well.",
          "The size is measured along the part's own edges, longer side first, so turning a part on the sheet doesn't change it. It is the finished size: leave room for the bit when you cut a board for it.",
          "Copy cut list (under the parts, or in the Edit menu) copies names, counts, sizes, board thickness and material, ready to paste into a spreadsheet.",
        ],
      },
      {
        heading: "Grain direction, and names on the parts",
        body: "The small board at the end of a row in the parts list shows which way that part's grain runs. Click it to go from none, to along the length, to along the width. The drawing shows each part's name with an arrow along its grain, and Nest lines the arrow up with the grain of the sheet.",
        tips: [
          "Grain belongs to the part, not to the sheet. Turn, copy or mirror the part and it stays right.",
          "A shelf cabinet from Insert comes with its grain set: up the sides, and side to side on the shelves, top and bottom.",
          "A round part has no length, so it has no grain to set.",
          "The names and arrows on the drawing are only there to read. Hide them with View ▸ Part names.",
          "Engrave part names (under the parts, or in the Edit menu) puts each name on its part as text, clear of the pockets and holes, and adds one shallow toolpath that runs before the parts are cut out. On a mill a V-bit draws one line round each letter, 0.4 mm deep. On a laser it is a light Score line: check the power on scrap.",
          "The names are cut into the face that is up on the machine. Move, resize or delete them like any text. Click Engrave part names again after a change: labels that are still right stay where you put them, and the others are brought up to date.",
          "A part with no name is called Part 1, Part 2 and so on, in the list as well as on the wood. A part too small for its name is left without, and the message says which.",
        ],
      },
      {
        heading: "Holes and cutouts you add to a part from Insert",
        body: "Add a cable hole, a row of shelf-pin holes or a logo to a part made with Insert, and it belongs to that part. Click the cabinet and everything you added to its parts is selected with it, so moving, turning or copying takes it all along. Edit… rebuilds the parts and brings what you added with them.",
        tips: [
          "Click a hole itself to select only the hole, and move it on its part.",
          "To select one side of a cabinet with its holes, right-click it and choose Select This Part.",
          "When Edit… changes a part's size, what you added keeps its distance from the part's lower-left corner, as it lay when it was inserted. To hold a hole a set distance from another edge, dimension it to that edge.",
          "If the part comes out too small for something you added, or is gone, a notice says so. That shape stays in the drawing and in its toolpaths, so move it or delete it before you cut.",
          "A shape you drew yourself does not take along what is inside it. Drag a box round both, or use Select This Part.",
        ],
      },
      {
        heading: "Cutting one part again",
        body: "When one part of a job comes out wrong, right-click it on the drawing or in the parts list and choose Cut this part again…. RapidCAM writes a program with only that part, for a piece of its own. Your drawing and its layout do not change.",
        tips: [
          "The dialog says how big a piece you need, which way its grain has to lie and where zero is. Zero is on that piece, not on the sheet the part was nested on.",
          "Parts with the same name can be mirror images of each other, such as the two sides of a cabinet. Pick which one; it is marked on the drawing.",
          "The part lies on the piece the way it lies in the drawing.",
          "Parts cut from both sides, and inlays, can't be cut on their own yet.",
        ],
      },
      {
        heading: "Boards of different thicknesses",
        body: "A job can be cut from more than one board: a drawer with 12 mm sides and a 6 mm bottom, for example. The stock is the first board. Each other board is drawn above it, with its thickness on its label. A part is cut from the board it lies on, and each board gets its own program, cut to its own thickness.",
        tips: [
          "For a box: in the Finger-Joint Box or the Sliding-Lid Box, set Bottom to Its own thickness and type the thickness. The grooves are drawn to fit it, and the bottom goes on a board that thick. The board is added if the job does not have one.",
          "For any other part: right-click it in the parts list of the Design Tree and choose which board to cut it from, or Cut from a new board….",
          "To set a board's size, thickness and material, or to remove it, open Project Settings and look under Material.",
          "Set a cut-through toolpath's depth to = -stock. On each board, stock is that board's own thickness, so one toolpath cuts through them all. A depth you typed as a number is the same on every board, and the pre-flight check says when it is too deep for one.",
          "In a formula, the first board you add is board2, the next board3. Hold the pointer over a board in Project Settings to see its name.",
          "Generate G-code writes one program per sheet, with the thickness in the file name. Send to machine asks which sheet to send.",
          "Nest parts on sheets packs each part onto its own board and never moves it to another.",
          "Changing the thickness of a board redraws the grooves of the box that uses it.",
          "Two-sided jobs, inlays, tiles and binary laser files work with one board only.",
        ],
      },
      {
        heading: "Re-nesting a job onto smaller sheets",
        body: 'A file laid out for a 4 × 8 sheet is no use on a machine that can\'t take one. "Nest parts on sheets…" in the toolpath panel packs the same parts onto the sheet size you choose, using as many sheets as it takes. A part is a closed outline and everything inside it — its holes, pockets, engraving and drill points all move with it, and the toolpaths that cut them follow without being redone. One Undo puts everything back.',
        tips: [
          "When you open a file whose parts are spread wider than your machine can reach, a notice says so and offers to nest them, with the machine's size already filled in as the sheet. It needs your machine's size, in Machine Settings.",
          "Gap between parts is the kerf: an outside profile takes a full bit diameter beside every edge (plus any finish allowance), so neighbours closer than that lose their edge to the cut. The gap starts at that width, read from your profile toolpaths; with no profile toolpath yet it assumes a ¼\" bit. The same pre-flight check that flags parts nested too tight checks the result.",
          "Moving a part by hand afterwards: drag it up to its neighbour and it stops one cut away, where both share a single cut line. Hold Ctrl while dragging to put it anywhere. If a cut would go into the part beside it, the strip it would take is marked in red on the drawing, with how far apart the two are and how far they need to be.",
          "Parts are packed by their real outlines, not their bounding boxes, so an L or a curved part can tuck into another's corner. They turn in quarter turns; tick Keep grain direction to allow only half turns.",
          "Parts with a grain direction (set in the parts list) are laid along the grain of the sheet, whichever way they were drawn. Grain of the sheet starts as the sheet's long side, which is how plywood and boards are usually sold; change it for one that runs the other way. A part drawn at an angle can't be lined up, since nesting only makes quarter turns, so it is left off the sheets and the message says so.",
          "Put small parts inside cut-outs uses the waste inside large openings. It is off by default because the order then matters: cut the inner parts before the opening around them, or they come loose with the slug.",
          'Sheets sit side by side on the canvas, each labelled. Generate G-code writes one program per sheet into a zip, each zeroed on its own sheet\'s corner and checked against its own blank. Send to machine asks which sheet to send.',
          "The old sheet's outline (a rectangle the size of a standard panel or of the stock around the parts) is recognised and left where it is. A part you added with Insert is never taken for one, even when it is the whole board; if its size came from the stock, nesting fixes it at the size it was. Clamps are not nested: one from Insert moves to the new sheet's edge, and one you drew stays where it is. Anything outside every part stays where it is too, and a part that doesn't fit is set aside, off the sheets; the summary after nesting says how many of each.",
          "A constraint or dimension that ties one part to another, to the origin or to the stock is removed, because the parts no longer move together. Horizontal and vertical constraints inside a part turn with it.",
          "Parts from a generator (a Finger-Joint Box, say) stay where they were nested when the generator rebuilds: after Edit…, or when the board thickness or joint clearance changes in Project Settings. Each keeps its turn and its lower-left corner. A part that comes out bigger grows up and to the right; if it then crowds its neighbour or runs past the stock, a notice says so and offers Nest again….",
        ],
      },
    ],
  },

  // ==========================================
  // 6. 3-D RELIEF MILLING & STL IMPORT
  // ==========================================
  {
    id: "relief-milling",
    title: "3-D Relief Milling & STL Import",
    category: "CAM & Toolpaths",
    summary:
      "Carving a height field — from an imported STL model or a greyscale image — with a roughing pass, a finish sized by the cusp it leaves, and a contour pass for steep walls.",
    keywords: [
      "relief",
      "3d",
      "stl",
      "mesh",
      "model",
      "height field",
      "heightfield",
      "carve",
      "roughing",
      "finishing",
      "cusp",
      "scallop",
      "ball-nose",
      "greyscale",
      "grayscale",
      "depth map",
      "halftone",
    ],
    sections: [
      {
        heading: "What a relief toolpath cuts",
        body: "A relief is a height field: every point on the stock gets one Z, and the cutter follows that surface in scan rows. It is 2.5-D, not full 3-D — there is a single height per (X, Y), so a relief cannot cut an overhang or an undercut. That covers carved signs, decorative panels, coins, moulds and terrain, and it is why a model with a flat back works best. The height field comes either from an imported 3-D model or from a greyscale image.",
        callout: {
          type: "note",
          title: "Undercuts are filled in, not cut",
          text: "Where a model does overhang, the height field keeps only the highest surface, so the shape under the overhang is filled in solid. The import preview shows you exactly where that happens before you commit to it.",
        },
      },
      {
        heading: "Importing a 3-D model",
        body: "File → Import → Import 3D Model (STL)…, or Open or Import a File on the start screen, loads a mesh and rasterises it into a height field. The model arrives with its toolpaths, in the order they are cut: roughing, finishing, then the cut-out. Press Generate G-code to see it cut in 3D. The dialog asks what an STL file does not say, and what you want made:",
        tips: [
          "Units — an STL carries no unit, so it is genuinely ambiguous whether the numbers are millimetres or inches. Get this wrong and the model arrives 25.4× out.",
          "Up axis — which way the model was modelled up. Z up (standard) is the usual answer, Y up (from some exporters) covers most of the rest, and Z down (carve the underside) gives you the mould of a shape rather than the shape itself.",
          "Detail resolution — how finely the mesh is sampled into the height field. Finer resolves smaller features and costs memory and time.",
          "Carve it: rough with an end mill, finish with a ball-nose — adds the two passes of a 3-D Relief. On a laser the model is engraved instead. Clear the box to place the model only, and add a 3-D Relief toolpath yourself later.",
          "Trace the perimeter and add a tabbed Profile cutout — adds a Profile (outside) toolpath around the model's silhouette, through the stock, with hold-down tabs, so the finished carving can be freed from the blank. A model that fills its own box is cut out along its edges.",
          "Stock — shown when the model does not fit the stock you have. It makes the stock big enough, with 2 mm left under a model that is cut out: the tabs are made of that wood, because the relief carves away what is above it. Use a board of that thickness at the machine, or clear the box to keep your stock.",
        ],
        callout: {
          type: "warning",
          title: "A model with no relief in it",
          text: "If the mesh is flat, or is a solid whose silhouette would simply become a rectangular plinth, RapidCAM says so at import rather than letting you cut a block with a picture-frame edge. Carving the underside (Z down) or picking a different up axis is usually what was meant.",
        },
      },
      {
        heading: "Rough first, then finish",
        body: "A relief of any depth is two operations. Roughing hogs out the bulk in flat Z-levels with a big cutter, ramping into each one, and stops short of the surface by the Finish allowance. Finishing then follows the actual surface with a smaller round cutter and only has that last skim to remove. Both passes share one stock model, so the finish cuts only where material is genuinely left rather than tracing the whole field again.",
        tips: [
          "Turn the roughing pass on with Roughing pass in the toolpath form; it gets its own Roughing Tool, Stepdown and Stepover, because it is a different cutter doing a different job.",
          "Skipping the roughing pass on a deep model asks the finishing cutter to take the full depth in one go, which is slow at best.",
          "Rest: previous tool ⌀ tells a second roughing pass which cutter already ran, so it clears only what that one could not reach.",
        ],
      },
      {
        heading: "Set the surface you want, not the stepover",
        body: "Between two neighbouring passes of a round cutter, a small ridge of uncut material is left standing. That ridge is the cusp (or scallop), and it — not the stepover number — is what you actually feel when you run a hand over the finished carving. RapidCAM sizes the finishing pass from the cusp you ask for, so the number you set is the surface you get on flat ground. On a slope the passes lie farther apart along the surface, and the ridge is taller: on a 45° slope about twice the number. A wider cutter leaves a bigger cusp at the same spacing, which is why the spacing cannot simply be a fixed fraction of the tool.",
        callout: {
          type: "tip",
          title: "Which cutter finishes a relief",
          text: "A ball-nose is the usual choice; a tapered ball-nose reaches deeper into narrow detail without the shank rubbing. A flat end mill also works and cuts vertical walls genuinely square, at the cost of faceting on shallow slopes.",
        },
      },
      {
        heading: "Steep walls need their own pass",
        body: "A raster finish that scans in rows resolves a shallow slope well and a near-vertical wall badly: on a steep face, consecutive rows land almost on top of each other and the wall is smeared rather than cut. Contour the steep areas adds a separate pass that follows those faces around instead of across them, so a model with both flat tops and steep sides comes out clean everywhere.",
      },
      {
        heading: "Carving a greyscale image",
        body: "The same operation carves an image instead of a mesh: brightness becomes depth, with black cut to full depth and white left at the surface. Import a picture with File → Import → Import Image…, choose Carve it as a relief and place it. It arrives with its roughing and finishing toolpaths, 3 mm deep: change the depth in the toolpath list.",
        tips: [
          "Tone curve (gamma, 1 = linear) reshapes how mid-greys map to depth, which is the main control over how a photograph reads once carved.",
          "Invert (carve the light areas) swaps which end of the range is cut — the difference between a relief and the mould that would cast it.",
          "Background threshold (0–1) treats every dot at or above that brightness as background to leave uncut, so a subject on a plain backdrop does not carve its own rectangle. Lower it when the backdrop is grey rather than white.",
          "Carve boundary (optional) confines the carving to a shape you drew, with Boundary offset to inset or outset that edge — positive carves past the loop, negative insets it, 0 leaves it alone.",
        ],
      },
      {
        heading: "Halftone: a photograph as V-grooves",
        body: "V-carve halftone (photo as V-grooves) is a different way to reproduce a photograph, and it is a mode on the relief operation rather than a separate toolpath type. Instead of carving a surface, it cuts parallel V-grooves whose width carries the tone: a V-bit's groove gets wider the deeper it goes, so a darker area is cut deeper and reads as a broader dark line. It is the same idea as a printed halftone screen, and it needs a V-bit rather than a ball-nose.",
        callout: {
          type: "note",
          title: "Mid-grey is not half depth",
          text: "Tone here comes from how much of the surface the groove covers, so the relationship between brightness and groove width is set by area, not by a gamma curve. Mid-grey is roughly 79% coverage, not 50% — RapidCAM handles this for you, and it is why halftone output looks correct rather than washed out.",
        },
      },
    ],
  },

  // ==========================================
  // 7. LASER CUTTING & RASTER ENGRAVING
  // ==========================================
  {
    id: "laser-machining",
    title: "Laser Cutting & Raster Photo Engraving",
    category: "Laser Machining",
    summary:
      "Vector cutting, line scoring, kerf compensation, power scaling, and high-detail raster image engraving.",
    keywords: [
      "laser",
      "engrave",
      "vector cut",
      "kerf",
      "power",
      "s-value",
      "dither",
      "floyd-steinberg",
      "atkinson",
      "dpi",
      "m3",
      "m4",
    ],
    sections: [
      {
        heading: "Vector Laser Cutting & Line Marking",
        body: "Generate laser toolpaths with precise power (S-value) and speed controls for CO2, Diode, and Fiber laser cutters:",
        tips: [
          "Vector Cut: Full-power pass to slice through acrylic, plywood, leather, cardboard, or veneer. Includes multi-pass cutting with Z-stepdown.",
          "Vector Marking / Score: Low-power, high-speed line tracing to etch sharp vector lines without cutting through.",
          "Kerf Compensation: Type the width your beam burns away into a cut toolpath's Kerf width, or into the dialog when you insert a part, and the path moves over by half of it so the part comes out the size you drew. Find it by cutting a test square with Kerf width at 0 and measuring how much smaller than drawn it is, often 0.1 to 0.2 mm. At 0 nothing is moved.",
          "Air Assist Control: Outputs M7/M8 commands to toggle high-pressure air assist for clean, soot-free cut edges.",
        ],
      },
      {
        heading: "Raster Photo & Graphic Engraving",
        body: "Convert bitmap images (PNG, JPG, SVG) into high-resolution laser raster scan lines with advanced dithering algorithms:",
        tips: [
          "Floyd-Steinberg Dithering: High-fidelity error diffusion algorithm ideal for detailed portrait photography and smooth gradients.",
          "Atkinson Dithering: Crisp, high-contrast algorithm with reduced midtone grain, perfect for wood and slate engraving.",
          "Threshold / Grayscale: Direct linear laser power mapping (M4 dynamic laser power mode in GRBL).",
          "Line Density & Scan Angle: Set lines per mm (e.g. 10 lines/mm = ~254 DPI) and unidirectional or bidirectional scanning.",
        ],
        callout: {
          type: "note",
          title: "GRBL M4 Dynamic Laser Mode",
          text: "Always use M4 (Dynamic Laser Power) for raster engraving on GRBL controllers. M4 automatically scales laser output power with machine acceleration/deceleration, preventing burned, over-exposed edges at the ends of scan lines.",
        },
      },
    ],
  },

  // ==========================================
  // 6b. TUFTING
  // ==========================================
  // Every claim here is read off cam/tuftgcode.ts, cam/tufting/* and the
  // Machine Settings / toolpath dialog rows (tuftMachineSection.ts,
  // sections/tuftSection.ts). Change one of those and this changes with it.
  {
    id: "tufting",
    title: "Tufting Rugs with a CNC Tufting Gun",
    category: "CAM & Toolpaths",
    summary:
      "Set up a tufting gun, fill shapes with rows of yarn or follow lines, and post G-code that keeps the gun facing the way it travels.",
    keywords: [
      "tufting",
      "tuft",
      "rug",
      "yarn",
      "carpet",
      "tufting gun",
      "pile",
      "a axis",
      "grblhal",
      "mirror",
    ],
    sections: [
      {
        heading: "Set up the machine",
        body: 'Choose "Tufting gun (rug)" as the machine type in New Project or Machine Settings. The drawing is the rug as it should look from the front; the frame of cloth is the stock. Machine Settings then shows a Tufting gun section:',
        tips: [
          "Needle in at Z and Needle out at Z: where Z presses the gun's foot against the cloth, and where it lifts the needle clear to travel and turn. Zero Z with the foot touching the cloth.",
          'Gun turning (A axis): "To set angles" stitches each line with the gun at the nearest of the angles you list (0, 45, 90, 135, 180 to start with) and turns between them only when it stops. "Freely, while stitching" turns the gun along curves between a lowest and highest angle, and stops to turn at corners sharper than the angle you set.',
          "Turn in place with the needle in: where one stitch ends exactly where the next starts, the gun turns there, up to half a turn, with the needle in, instead of lifting out, turning and going back in. A bigger turn is made with the needle out. On to start with; untick it if your gun has to come out of the cloth to turn.",
          "Stop the gun to turn: the gun stops for each turn in place and starts again after, so it doesn't keep sewing on one spot while it turns. Each turn then takes the two waits below as well. It needs both Gun on and Gun off. Settings saved before this option existed keep the gun running until you tick it.",
          "Gun turn speed: how fast the gun turns on its own, in degrees a minute, in place and at the start of a run with the needle out. 0 turns at the controller's rapid speed for A. The controller's own limit for A still applies.",
          "Y only moves up while stitching: every line is stitched bottom to top, and the gun travels back down with the needle out.",
          "Mirror left-right: a rug is tufted from its back, so the program is mirrored for the front to read the way you drew it. Untick it if your design is already mirrored.",
          "Gun on and Gun off: the G-code that switches the gun (M3 S1000 and M5 to start with). Leave them blank to run the gun by hand. Wait after gun on gives it time to reach speed; Wait after gun off pauses before the needle lifts, for a gun that runs on for a moment after it is switched off, such as one that stops itself with its needle and scissor clear of the cloth. A pause can't move a gun that has already stopped with a tool in the cloth.",
        ],
        callout: {
          type: "note",
          title: "Which way is A0",
          text: "A0 means the gun travels right (+X), A90 up and A180 left, as seen from the gun's side of the cloth. Zero your A axis that way. If it turns the wrong way, reverse the A direction on the controller ($3 on grblHAL). If your A limit switch is on the left, set A0 points to Left: A0 is then left, A90 up and A180 right, and A has to turn the other way, so reverse its direction ($3) and its homing direction ($23).",
        },
      },
      {
        heading: "One toolpath per yarn",
        body: "A tufting job has two toolpath types:",
        tips: [
          "Tuft fill: fills each closed shape with rows of yarn, Row spacing apart, after tufting its outline (untick Tuft the outline first to skip it). Rows run vertical, horizontal or diagonal; holes such as the middle of an O stay empty.",
          "Tuft line: tufts one row of yarn along each line, open or closed. Lines that meet end to end are joined first, so the gun doesn't lift at every join.",
          "Stop to change yarn first puts an M0 pause before the toolpath, never before the first one. Set a Yarn Change position in Project Settings and the gun moves there before each pause.",
          "If your controller runs its own tool-change routine, set Yarn change to Tool change (T… M6) in Machine Settings. The program then writes T1 M6 before the first toolpath and T2 M6, T3 M6… at each yarn change instead of the pause, and leaves moving to a change position to the controller.",
          "Stitch speed is how fast the gun travels while it tufts.",
        ],
      },
      {
        heading: "From a picture",
        body: "Image to Tufting, in the toolpaths panel (or Start from a picture in Add Toolpath, while the drawing is empty), turns a picture into a job: pick the picture, the rug's width and how many colours to find, and each colour becomes a yarn with its own layer and Tuft fill.",
        tips: [
          "Each colour row shows the colour found beside the yarn's colour. Rename the yarn, set its colour to your real yarn, give two colours the same yarn, or set a colour to Don't tuft to leave bare cloth. The see-through part of a PNG starts as Don't tuft.",
          "The preview is what gets tufted: the picture at half a row per square, with patches smaller than Smallest patch joined to the colour around them.",
          "Neighbouring colours share their border exactly, so there is no gap and no double row between them. The fills skip Tuft the outline first for the same reason.",
          "The largest yarn comes first. Drag the toolpaths into your own order; the yarn changes follow.",
          "Flat artwork and logos work best. The shading in a photo turns into bands of colour.",
        ],
      },
      {
        heading: "How the program is stitched",
        body: "Each stretch of stitching is one run: travel with the needle out while the gun turns, needle in, gun on and a short wait, stitch, gun off, needle out. When the next run starts exactly where one ends and Turn in place is on, the gun turns where it stands instead (stopping for the turn if Stop the gun to turn is on), and carries on. RapidCAM cuts every line into runs the gun can stitch facing the way it travels:",
        tips: [
          "When Y only goes up, a line drawn downhill is stitched from its lower end, and a circle becomes two halves, each stitched bottom to top.",
          "A gun with set angles stops to turn wherever a line needs a different angle: in place with Turn in place on, otherwise with the needle out. A freely turning gun turns as it stitches, using inverse-time (G93) moves so turning doesn't slow the stitch.",
          "Curves are posted as arcs (G2/G3) wherever a gun with set angles holds one angle round them. A freely turning gun's curves stay short straight moves, because it turns along them.",
          "Upright fill rows are all stitched bottom to top, each a run of its own. Rows across alternate direction, and with Turn in place on, each row is joined to the next by a short stitch along the shape's edge, so most shapes fill without lifting; a hole, a dent in the edge or a very shallow edge still takes a lift. With Turn in place on, across is the quickest fill, and it is the one a new Tuft Fill starts with.",
          "A line in a direction the gun can't face at all is left out, and the program says so in a NOTE.",
        ],
      },
      {
        heading: "Checks and preview",
        body: "Before you export, the pre-flight reads the finished program back and reports any rapid with the needle in the cloth, any stitch that moves down when Y may only go up, any turn with the needle in that the gun can't make, any angle the gun can't reach, any stitch that doesn't run the way the gun is pointing, and any stitch outside the frame.",
        tips: [
          "The drawing shows every toolpath's stitch paths in its colour, over the design as you drew it. Select a toolpath to see its travel moves and arrows for the way each run is stitched; with View ▸ Tool Swath on, it is drawn as wide as a row of yarn.",
          "The run-time estimate leaves out the time the gun takes to turn.",
        ],
        callout: {
          type: "warning",
          title: "Dry-run the first program",
          text: "Tufting support is new and has not yet run on a real tufting machine. Run your first program with the gun switched off and no cloth in the frame, and watch that the gun turns and travels the way you expect.",
        },
      },
    ],
  },

  // ==========================================
  // 7. TOOL LIBRARY & FEEDS/SPEEDS
  // ==========================================
  {
    id: "tool-library",
    title: "Tool Library & Feeds and Speeds Reference",
    category: "Tool Library & Speeds",
    summary:
      "Keep your cutters in the Tool Library, with each one's default spindle speed and feed rates. Set the project's material and its end mills take published feeds and speeds. Plus reference formulas for working them out yourself.",
    keywords: [
      "tool library",
      "feeds",
      "speeds",
      "rpm",
      "feedrate",
      "chipload",
      "sfm",
      "endmill",
      "ballnose",
      "v-bit",
      "materials",
      "material",
      "softwood",
      "hardwood",
      "plywood",
      "mdf",
      "acrylic",
      "plastic",
      "aluminium",
      "aluminum",
      "flutes",
      "stepdown",
      "sienci",
    ],
    sections: [
      {
        heading: "Tool Library Management",
        body: "Open the Tool Library with Manage Tools in the CAM bar. Each tool stores its shape (type, diameter, and the angle or tip size its type needs), a tool number, and the defaults an operation starts from: spindle speed, feed rate, plunge rate, safe Z, and optionally a stepdown and its number of flutes. Loading a tool that has a stepdown into a toolpath sets that toolpath's Stepdown, unless the Stepdown is a formula. There are six tool types:",
        tips: [
          "End Mill: square bottom, for profiles, pockets, and facing.",
          "Ball Nose: rounded tip, for 3D relief carving and smooth contoured surfaces.",
          "V-Bit: an angled tip with any included angle (60° and 90° are common) and an optional flat tip, for V-carving, chamfers, and lettering.",
          "Tapered Ball Nose: a tapered cutter with a small ball tip, for fine relief detail.",
          "Drill: a twist drill with its point angle (118° by default), for drilling holes.",
          "Thread Mill: one small tooth on a thin neck, for cutting a screw thread in the wall of a hole.",
          "Import Fusion 360 Tool Libraries: Click 'Import...' or drag and drop Autodesk Fusion 360 (.tools or .json) files to preview, search, filter by type, and batch-import tools with automatic T-number assignment.",
          "Import other tool libraries: an installed tool library import plugin (Plugins → Browse plugins, e.g. Vectric tool database for .vtdb files) lets 'Import...' read its format too. RapidCAM checks every tool it reads; tools it refuses are listed in the preview with the reason, and tools already in your library start unticked.",
          "Quick Search & Filter: Use the search box at the top of the Tool Library sidebar to quickly filter your bits by name, type, diameter, or tool number.",
        ],
      },
      {
        heading: "Editing, Selecting and Reordering Tools",
        body: "Click a tool in the list to edit it on the right. Changes are kept as you go.",
        tips: [
          "Lengths take fractions and units: type 1/8, 1/8\" or 3.175mm into a diameter, tip diameter, stepdown or safe Z. A value the box cannot read, or one out of range (a zero diameter, a negative safe Z), is shown in red with the reason, and the tool keeps its old value.",
          "Select several tools: Ctrl-click (Cmd-click on a Mac) adds or removes one, Shift-click selects a range, Ctrl+A selects all. Delete (the button or the Delete key) removes the whole selection after one confirmation. Toolpaths that use a deleted tool keep their own copy of it.",
          "Reorder: drag tools up and down the list, or use the ↑ and ↓ buttons. Dragging a selected tool moves the whole selection. The order is also the order of the Load from Library list in the toolpath form.",
        ],
      },
      {
        heading: "Which tool a toolpath gets",
        body: "RapidCAM picks a toolpath's tool from your Tool Library, so the toolpath posts the tool number and the feeds you gave that tool.",
        tips: [
          "A new toolpath starts with the tool of the last toolpath that uses the same type of tool: the bit already in the spindle costs no tool change. With none yet, it starts with your library's tool of that type in the unit you draw in, the one with the lowest tool number. Out of the box that is the 3mm End Mill, T8, when you draw in millimetres, and the 1/8\" End Mill, T1, in inches.",
          "On holes, a new toolpath starts with a bit that gets into every hole: the bit of the latest toolpath that does, so one the job already uses before a new one. With none, it starts with the end mill in your library that gets in, closest in size to the one the last toolpath used.",
          "V-Carve and Chamfer load your library's first V-bit, and a 3-D relief of a picture its first ball nose. Change to a type that needs neither and the tool you had comes back.",
          "Parts from the Insert menu with Create toolpaths ticked, and Suggest Toolpaths, give each toolpath the library tool closest to the size the cut was planned for, never one wider than the cut can take. A hole is drilled only with a drill of the hole's own size.",
          "A tool in the unit you draw in comes first: in an inch job, a cut planned for 6 mm gets your 1/4\" End Mill, not the 6mm End Mill that is closer. A tool in the other unit is used only when none in yours fits.",
          "If nothing in your library fits one of a part's toolpaths, that toolpath uses a bit of the part's own size, on a tool number no library tool has, and a message names it. Add a tool that fits to your library, or pick one in the toolpath.",
          "A tool this job already uses keeps the job's copy: a new toolpath on it does not change the feeds the others cut at. Update in the Toolpaths panel, or Load from Library, brings a job's copy up to date with your library.",
          "A tool RapidCAM picks for you takes its own tool number, unless another cutter in this job already holds that number, as one can in a file made before toolpaths took their tools from the library. Then it gets a number nothing else uses, so two cutters never share one.",
        ],
      },
      {
        heading: "When you change a tool in the library",
        body: "A job keeps its own copy of each tool, so changing a tool in the Tool Library never changes a toolpath by itself: a program you have already cut stays the way it was. When the two differ, the Toolpaths panel says so, with the tool's old and new numbers and how many toolpaths use it.",
        tips: [
          "Update takes the library's numbers into this job, for every toolpath on that tool. Undo puts it back.",
          "Keep leaves the job as it is and hides the notice until the numbers change again or you reopen RapidCAM.",
          "An update leaves tool numbers alone. A toolpath's Stepdown follows only while it is still the one the tool came with: one you typed, or a formula, stays.",
          "A toolpath whose feed, speed or tool size you edited has its own numbers and is not updated.",
          "With a material set, its published feeds and speeds stay, so changing those in the library shows no notice for a tool they cover.",
          "Changed the tool's type in the library, or deleted it? The job keeps its copy and there is no notice.",
          "Load from Library in the toolpath form does the same for one tool, and says how many other toolpaths change with it. Nothing changes until you click Apply.",
        ],
      },
      {
        heading: "Material: published feeds and speeds",
        body: `Project Settings ▸ Material ▸ Type, also asked in New Project, says what the board is. Choosing one sets the spindle speed, feed rate, plunge rate and depth per pass (Stepdown) of every toolpath on a 1/8" or 1/4" flat end mill to the numbers ${CUT_SOURCE.publisher} publishes in its LongMill ${CUT_SOURCE.title} tables (${CUT_SOURCE.set}), tested on ${CUT_SOURCE.machine}. They are a starting point, not a promise: your machine, bit and board may want different ones.`,
        tips: [
          "What it sets: every tool in this job that has published numbers, and every toolpath that runs one, a depth per pass you typed included. A depth per pass that a formula drives is kept. A message says how many toolpaths changed and which tools have nothing published. Undo puts it all back.",
          `Which tools: a flat end mill with 1 or 2 flutes, within ${Math.round(NEAREST_SIZE * 100)}% of 1/8" or 1/4". A 3 mm bit takes the 1/8" numbers and a 6 mm bit the 1/4" ones, and the toolpath form says which it uses. The built-in end mills have 2 flutes, and a job saved before flute counts existed gets theirs when it opens. For your own, set Flutes in the Tool Library, then load the tool into its toolpath again with Load from Library: a job keeps its own copy of each tool. An end mill with no flute count gets nothing: a single-flute bit on the two-flute numbers would take twice the chip it was tested at.`,
          "Not covered: V-bits, ball noses, drills, other sizes, bits with 3 or more flutes, and a toolpath that isn't on a Tool Library tool keep their own numbers.",
          "New toolpaths take the numbers too: a tool that joins the job while a material is set comes in with them. Your Tool Library itself never changes.",
          "Not set changes nothing: the numbers already in the job stay.",
          "Edit a feed or speed in a toolpath and that toolpath has its own numbers from then on.",
          "The depth per pass is the one published for slotting, a cut as wide as the bit, which every profile is and the first pass of every pocket is. The deeper one published for pocketing is not used.",
          "Pre-flight warns when a profile, pocket or engraving cuts deeper per pass than the published depth for its tool in the project's material.",
        ],
        table: {
          headers: ["Material", "End mill", "Spindle (rpm)", "Feed (mm/min)", "Plunge (mm/min)", "Depth per pass (mm)"],
          rows: PUBLISHED_CUTS.map((c) => [
            MATERIAL_NAME_EN[c.material].replace(/^./, (ch) => ch.toUpperCase()),
            `${c.size}, ${c.flutes === 1 ? "1 flute" : `${c.flutes} flutes`}`,
            c.spindleSpeed.toLocaleString("en-US"),
            c.feedrate.toLocaleString("en-US"),
            c.plungeRate.toLocaleString("en-US"),
            String(c.stepdown),
          ]),
        },
        callout: {
          type: "warning",
          title: "Plastics melt",
          text: `For acrylic and polycarbonate, ${CUT_SOURCE.publisher} advises an upcut single-flute bit at a low spindle speed, so the chips are big enough to carry the heat away. If chips stick to the bit or melt onto the work, raise the feed or lower the speed. Use cast acrylic rather than extruded where you can.`,
        },
      },
      {
        heading: "Feeds & Speeds Reference",
        body: "For any tool the material table above does not cover, RapidCAM does not work feeds and speeds out for you: you type the spindle speed and feed rate into the tool or the toolpath. These are the standard formulas for working them out by hand. A good feed rate and spindle speed prevent tool breakage, chatter, a poor surface finish, and burned material:",
        codeSnippet: {
          title: "Feeds & Speeds Formulas (reference)",
          code: "Feed Rate (mm/min) = Spindle RPM × Number of Flutes × Chip Load (mm/tooth)\nSurface Speed (SFM) = (Spindle RPM × Tool Diameter in Inches × π) / 12\nChip Load per Tooth = Feed Rate / (RPM × Number of Flutes)",
        },
      },
    ],
  },

  // ==========================================
  // 8. POST-PROCESSORS & G-CODE
  // ==========================================
  {
    id: "post-processors-gcode",
    title: "Post-Processors & G-Code Reference",
    category: "Post-Processors & G-Code",
    summary:
      "The controllers RapidCAM writes programs for (GRBL, LinuxCNC, Smoothieware, Marlin), how to choose yours, and a G-code command cheat sheet.",
    keywords: [
      "post processor",
      "gcode",
      "grbl",
      "controller",
      "linuxcnc",
      "grblhal",
      "fluidnc",
      "carbide",
      "shapeoko",
      "marlin",
      "smoothieware",
      "smoothie",
      "g0",
      "g1",
      "g2",
      "g3",
      "arc fitting",
      "thumbnail",
      "file preview",
    ],
    sections: [
      {
        heading: "Which controller to choose",
        body: "Each program is written in the G-code your machine's controller understands. Your first export asks which controller you have, once. After that it shows on the Machine button in the top bar (\"Machine · GRBL\"), and as the Controller line in the export preview, where picking another writes the program again for it. Machine Settings changes it too. Mill and laser keep separate controllers.",
        tips: [
          "GRBL / grblHAL / FluidNC (the default for a mill): most hobby routers, including Shapeoko, LongMill, X-Carve and 3018-style desktop machines, and anything you run from gSender or ncSender. Curves are written as short straight moves, which every controller here can run.",
          "LinuxCNC / PathPilot: the same program, except that a curve engraving is written as a G5 spline. A GRBL controller stops at the first G5 with error:20, so if you send a LinuxCNC program to gSender, ncSender or over USB, RapidCAM offers to switch to GRBL first.",
          "Smoothieware (Smoothieboard): tool changes pause with M600 (type resume, or send M601, to continue) because Smoothieware ignores M0 and has no M6, and programs end with M2.",
          "Carbide Motion (Shapeoko, Nomad) runs GRBL: choose GRBL.",
          "Lasers: GRBL / FluidNC with M4 (dynamic power) or M3 (constant power), Marlin, Smoothieware, LinuxCNC (PWM spindle), and Ruida DSP (.rd, experimental).",
          "There is no separate post for Mach3 or Mach4.",
        ],
      },
      {
        heading: "At the machine: what to set up, and the setup sheet",
        body: "The export preview says what to do before you press start. The picture shows the board, its clamps and the zero point. Under it: the stock and its size, where to set zero, each bit in the order it goes in, whether the program stops for you to change it, its spindle speed and feeds, how deep the cut goes and how far into the board underneath, and how far the bit reaches past the edges of the stock. Print setup sheet puts the same on one page to take to the machine, with room for notes; your browser's print window can save it as a PDF.",
        tips: [
          "A job that is several programs (parts nested on more than one sheet, a two-sided job, an inlay) opens one preview with a tab for each, and one Export button for all of them. A tab says if the check found something in its program. What is the same for all of them stands above the tabs. The setup sheets print together, one page per program.",
          "For a two-sided job, side B's page says which way to turn the stock over and what to do with zero.",
          "Machine Settings has where zero starts on new drawings: which corner, edge or the center of the stock, and whether Z0 is on top of it or on the surface it lies on. A drawing you already have keeps its own zero, and so does an example.",
          "The bits, their speeds and feeds, the depth and the reach are read from the finished program, not from the toolpath settings. Where toolpaths share a bit but not a speed, each is named with its own. Two numbers, as in 600–1000 mm/min, mean the program uses both: it goes in more slowly than it cuts, for example.",
          "A program that sets no spindle speed says so: set it on the router's dial and start the spindle yourself.",
          "For a laser, each toolpath has its power, speed, passes and kerf. The number in brackets after the power is what the program sends to your controller for that percentage.",
          "The page is headed with the project's name, or with the job name from Project Settings when the project has none.",
          "A bit the program does not stop for is shown as a warning. That happens when pausing for tool changes is turned off in Machine Settings.",
          "RapidCAM cannot see your machine. The sheet tells you where zero should be, not where you put it.",
        ],
      },
      {
        heading: "Arc Fitting (G2 / G3 Optimization)",
        body: "Instead of exporting thousands of tiny fragmented straight line segments (G1) that can cause controller stuttering, RapidCAM includes an intelligent Arc Fitting filter. It reconstructs smooth circular arcs (G2 clockwise / G3 counter-clockwise), reducing file size by up to 85% and producing glass-smooth cut contours.",
      },
      {
        heading: "Embedded thumbnails in exported G-code",
        body: "Every exported .nc program embeds a small preview image of the part as G-code comment lines (; thumbnail begin … end) in the PrusaSlicer-compatible PNG format. OS file managers and slicers can display it; CNC senders (gSender, ncSender, GEditor) safely ignore it and draw their own toolpath. To see the thumbnails in your file browser:",
        tips: [
          "Windows: install a G-code thumbnail handler — PowerToys' File Explorer add-ons, or the preview handler that ships with PrusaSlicer / Bambu Studio / OrcaSlicer — then associate .nc with it (these handlers register .gcode by default).",
          "macOS: install a G-code Quick Look generator (PrusaSlicer / Bambu Studio / OrcaSlicer ship one, or use a standalone .qlgenerator) and register it for .nc — Finder then shows the thumbnail in the preview pane (Space), gallery, and icon views.",
          "Linux: install a G-code thumbnailer for your file manager (GNOME Files / Nautilus or Thunar) that reads the PrusaSlicer thumbnail block, and register it for .nc.",
        ],
        callout: {
          type: "note",
          title: "Safe everywhere",
          text: "The thumbnail is plain comment lines — every controller and sender skips it, so it never affects the cut.",
        },
      },
      {
        heading: "G-Code Command Reference Cheat Sheet",
        body: "Quick reference for fundamental CNC G-code commands generated by rcam:",
        table: {
          headers: ["Code", "Category", "Description & Usage"],
          rows: [
            [
              "G0",
              "Motion",
              "Rapid positioning move at maximum machine travel speed (non-cutting).",
            ],
            ["G1", "Motion", "Linear coordinated feed move at programmed feedrate (F value)."],
            [
              "G2 / G3",
              "Motion",
              "Clockwise (G2) or Counter-Clockwise (G3) circular arc motion (I/J or R).",
            ],
            ["G4", "Dwell", "Dwell / pause in seconds or milliseconds (P value)."],
            ["G17", "Plane", "Select XY working plane for arc interpolation."],
            ["G20 / G21", "Units", "Set units to Inches (G20) or Millimeters (G21)."],
            ["G28 / G30", "Homing", "Return to machine reference home position."],
            [
              "G90 / G91",
              "Distance",
              "Absolute programming (G90) vs Incremental relative programming (G91).",
            ],
            ["G54 - G59", "Work Offset", "Select Work Coordinate System (WCS) offset 1 through 6."],
            ["G92", "Set Zero", "Set temporary coordinate offset / zero active axis positions."],
            [
              "M3 / M4 / M5",
              "Spindle / Laser",
              "Spindle CW (M3), Spindle CCW / Dynamic Laser (M4), Spindle Stop (M5).",
            ],
            [
              "M7 / M8 / M9",
              "Coolant",
              "Mist Coolant (M7), Flood Coolant / Air Assist (M8), Coolant Off (M9).",
            ],
            ["M30", "Program End", "Program end and reset / rewind."],
          ],
        },
      },
    ],
  },

  // ==========================================
  // 9. 3D SIMULATION
  // ==========================================
  {
    id: "simulation-cnc",
    title: "3D View & Simulation",
    category: "Simulation & CNC",
    summary:
      "See the finished part in the drawing, turn it, and watch the tool cut it before the program reaches a machine.",
    keywords: [
      "simulation",
      "simulate",
      "animate",
      "3d preview",
      "3d view",
      "stock",
      "verify",
      "preview",
      "side b",
      "rotary",
    ],
    sections: [
      {
        heading: "The 3D View",
        body: "There is no separate 3D window: the finished part is in the drawing itself. Bring it in with the Show cuts slider under the drawing, and drag with the (Right Mouse Button) to turn it. View menu → 3D View does the same with a click.",
        tips: [
          "What you see is worked out from the same tool shapes, depths and passes as the program: tabs, rounded inside corners and leftover material are there because the machine will leave them.",
          "A note in the corner of the drawing says when a toolpath takes nothing off, and why.",
          "A laser job shows the burn. A tufting job has nothing to cut, so it has no slider.",
          "The 🍌 button under the drawing lays a banana on the material, 180 mm (about 7 in) long, to show how big things are. Drag it with the Select tool to move it; lines over it are picked first. The slider does not fade it. Press the button again to take it away. It is not saved in the design and is never cut.",
        ],
      },
      {
        heading: "Simulate: watch the tool cut",
        body: "Press Simulate, beside the slider, and the cutter goes through the job in order, carving as it goes. It runs ten times as fast as the machine, each move at its own feed rate, so a slow plunge takes longer than a fast cut.",
        tips: [
          "The slider has a setting of its own for Simulate, which starts at 100%. Lower it while it plays if you want to see the drawing as well. When you leave with the ✕, the drawing's own setting comes back.",
          "Drag the time line to go to any moment, forward or back. The ✕ leaves the simulation and shows the finished part.",
          "The list on the left goes to the start of a toolpath, and shows which one is being cut.",
          "The cutter is drawn at its true size and shape, and named at the end of the row. It changes with the tool.",
          "You can turn, pan and zoom while it plays. If you change the drawing or a toolpath, it stops, because it would no longer be your job.",
          "It plays one sheet of a nested job, the one in the middle of the view. The list takes you to the others. On a two-sided job it plays the face you are looking at.",
        ],
        callout: {
          type: "note",
          title: "Not for rotary jobs yet",
          text: "Round stock shows its cuts, flat and as a bar, but the cutting cannot be played.",
        },
      },
      {
        heading: "Direct Machine USB Control (Web Serial)",
        body: "Connect your computer directly to your CNC machine or laser controller (GRBL, FluidNC, Marlin) using a USB cable and the Web Serial API. No intermediate sender software is required.",
        tips: [
          "Live Machine DRO: Real-time Work Position (WPos) and Machine Position (MPos) readout, feed rate, and spindle speed.",
          "Homing & Axis Zeroing: One-click homing ($H), alarm unlock ($X), and individual or global axis zeroing (G10 L20 P1).",
          "Jog Controls: Precise directional jogging with configurable step sizes (0.1mm to 100mm) and speed settings.",
          "Touch Plate Z-Probing: Automated G38.2 probe cycle with custom plate thickness for rapid surface zeroing.",
          "Tool Change Handling: Automated pause and guidance for manual bit changes, with full support for hardware ATCs.",
          "G-Code Streaming: Ping-pong transmission with real-time Feed Hold (!), Resume (~), and Abort soft-reset (Ctrl+X).",
        ],
      },
    ],
  },

  // ==========================================
  // 10. SHORTCUTS & PRODUCTIVITY
  // ==========================================
  {
    id: "my-setup",
    title: "Back Up or Move Your Setup",
    category: "Files & Version Control",
    summary: "Save your tools, machine settings and presets in one file, and load it in another browser or the desktop app.",
    keywords: [
      "setup",
      "backup",
      "back up",
      "transfer",
      "move",
      "another computer",
      "desktop app",
      "browser",
      "tool library",
      "machine settings",
      "restore",
      "rcamsetup",
    ],
    sections: [
      {
        heading: "Why a file",
        body: "RapidCAM keeps your tools and machine settings in the browser you use, or in the desktop app. Each has its own, and clearing a browser's site data removes them. A setup file is your backup, and the way to have the same setup in both. Your designs are separate: they are .rcam files.",
        tips: [
          "To carry on with the open design in the desktop app, use File ▸ Open in Desktop App… in the browser. It saves a copy of the design; open that from the browser's downloads and it opens in the desktop app. The two copies are separate from then on.",
        ],
      },
      {
        heading: "Save it: File ▸ My Setup ▸ Save My Setup…",
        body: "You get one .rcamsetup file with your tool library, Machine Settings (with your start and end G-code, and the touch plate and USB settings), laser material presets, saved blocks, and the defaults you saved for new projects.",
        tips: [
          "It leaves out your designs, plugins, your rcamhub sign-in, which sender you use and its address, the language and the interface size.",
        ],
      },
      {
        heading: "Load it: File ▸ My Setup ▸ Load My Setup…",
        body: "Pick the file, or drop it on the window. RapidCAM shows what is in it beside what you have now. Each part you tick replaces what is here; it is not added to it. Undo in the next window puts everything back.",
        tips: [
          "A part the file has nothing for cannot be ticked, so loading never empties your library.",
          "A damaged tool, preset or block is left out and named, and the rest load.",
          "If the file's controller comes from a post plugin you have not installed here, no controller is set, and RapidCAM asks for one before the next export.",
          "Toolpaths you already have keep their own tools, speeds and feeds.",
        ],
        callout: {
          type: "warning",
          title: "Somebody else's setup file",
          text: "Its start and end G-code goes into every program you export. RapidCAM shows it to you before you load it. If you don't know what it does, leave Machine Settings unticked.",
        },
      },
    ],
  },
  {
    id: "version-control",
    title: "Version Control & Merging Designs",
    category: "Files & Version Control",
    summary:
      "Keep .rcam designs in git, and merge two people's edits by shape rather than by line.",
    keywords: [
      "git",
      "version control",
      "merge",
      "conflict",
      "history",
      "collaborate",
      "team",
      "branch",
      "diff",
      "revision",
    ],
    sections: [
      {
        heading: "Why a .rcam file suits version control",
        body: "A .rcam file is plain, pretty-printed JSON, so git stores and diffs it with no help at all. Saving a design you have not changed produces the same bytes it had before, which means a diff shows only what you actually edited.",
        callout: {
          type: "note",
          title: "Text designs are the exception",
          text: "The first save of a design containing text embeds the font outlines so the file cuts identically on any machine. That is a large one-time addition; afterwards it is stable again.",
        },
      },
      {
        heading: "Seeing what changed: File ▸ Compare With…",
        body: 'Pick a second .rcam and the canvas shows the two versions at once: shapes only the open design has are green, shapes only the other one has are red, and shapes that exist in both but differ are amber with their previous position drawn behind them as a dashed red outline. Beside the canvas is the list of what changed and by how much — "moved 0.20 mm", "⌀10.00 mm → ⌀14.00 mm". Pick a row and the view flies to that change and rings it, or step through them with the arrows in the compare strip. Exit Compare puts the editor back. Neither file is ever written, and you can keep working while a comparison is on screen — fix something you spot and the comparison follows the edit.',
        tips: [
          "Identical changes collapse into one row with a count, so an array where every copy shifted by the same amount reads as one line rather than forty.",
          "A scalloped cloud marks a change too small to see at the current zoom — a hole moved a fifth of a millimetre is about a pixel and a half when the whole design is on screen. Zoom in and the clouds retire as the geometry becomes clear.",
          "Regenerating a pattern gives every copy a new identity, so a comparison by name alone would call an untouched array forty deletions. Shapes that are identical and in the same place are recognised as unchanged however they are named.",
          "Geometry that has moved by less than a ten-thousandth of a millimetre is treated as unmoved — that is the solver settling, not an edit.",
        ],
        callout: {
          type: "note",
          title: "Changes the canvas cannot draw",
          text: "Toolpaths, tools, stock and machine settings are compared too, but they have no shape to colour. When any have changed the compare strip says so, next to the counts.",
        },
      },
      {
        heading: "Merging is the part that needs help",
        body: "Git merges by line, and a design is not lines — it is a set of shapes that happen to be written down in an order. Two people each adding a shape both append to the end of the entities list, so both write to the same lines and git reports a conflict every time, on edits that have nothing to do with each other.",
        tips: [
          "RapidCAM ships a merge driver that works on shapes instead of lines. Once installed, git uses it automatically.",
          "It disagrees only when both sides changed the SAME thing — the same corner of the same rectangle, say.",
          "Two people moving different corners of one rectangle is not a conflict.",
          "One side deleting a shape the other edited IS a conflict, and the edited shape is kept: deleting it again is one click, redrawing it is not.",
        ],
      },
      {
        heading: "Installing the merge driver",
        body: "Download one file, then run three commands in the folder holding your designs. It needs Node and nothing else — no copy of RapidCAM's source.",
        codeSnippet: {
          title: "One-time setup, in your designs repository",
          code: [
            "curl -O https://rcamhub.com/rcam-merge.mjs",
            "",
            'git config merge.rcam.name "RapidCAM .rcam merge"',
            'git config merge.rcam.driver "node /full/path/to/rcam-merge.mjs %O %A %B"',
            'echo "*.rcam merge=rcam" >> .gitattributes',
          ].join("\n"),
        },
        callout: {
          type: "warning",
          title: "Use an absolute path",
          text: "Git runs the driver from the top of the repository, not from the folder you were standing in. A relative path will look like it worked until the first merge from a subdirectory.",
        },
      },
      {
        heading: "What a conflict looks like",
        body: "On a conflict the driver still writes a complete, loadable design — your side kept wherever the two disagreed — and tells git the file needs attention. There are no conflict markers in the file, because a .rcam full of them would not open at all. Open it, fix the few places named, and commit.",
        tips: [
          "It also names a shape that has fallen out of the job: added to a toolpath on the other branch and left out of the merged one, it would still be DRAWN but no longer CUT.",
          "The same goes for a shape added to a block (it comes loose) or a pattern regenerated on both sides (both sets of copies are kept).",
          "Two people each adding a variable with the same name merges cleanly and leaves the name ambiguous — formulas reference variables by name, so rename one.",
        ],
        callout: {
          type: "tip",
          title: "The full guide",
          text: "rcamhub.com/docs/version-control.md covers the measured behaviour of each case, and the fuller merge available if you have RapidCAM's source checked out.",
        },
      },
    ],
  },

  {
    id: "plugins",
    title: "Plugins: Adding Parts, Controllers, Importers & Commands",
    category: "Plugins",
    summary:
      "Install other people's plugins to add parts, machine controllers, tool library importers and commands on the shapes you select.",
    keywords: [
      "plugin",
      "plugins",
      "extension",
      "add-on",
      "addon",
      "gadget",
      "install",
      "update",
      "remove",
      "sandbox",
      "post plugin",
      "importer",
      "command",
    ],
    sections: [
      {
        heading: "What a plugin can add",
        body: "A plugin is one file, written by someone other than RapidCAM, that adds any mix of four things. Once it is installed, the Plugins menu lists each plugin by name, with everything it adds underneath.",
        table: {
          headers: ["It adds", "Where you find it"],
          rows: [
            [
              "Parts: a shape you set up with a few numbers, like the built-in Finger-Joint Box",
              "The Insert menu, and the Plugins menu. Select a placed part and click Edit… to change its numbers.",
            ],
            [
              "A controller, also called a post-processor: the dialect of G-code your machine reads",
              "Machine Settings, next to GRBL, LinuxCNC and Smoothieware. Pick it there to use it.",
            ],
            [
              "A tool library importer: reads another CAM program's tool file",
              "Tool Library ▸ Import..., which then accepts that file type too.",
            ],
            [
              "Commands: change the shapes you select",
              "The Plugins menu, and Plugins in the right-click menu when something you selected is a shape the command works on.",
            ],
          ],
        },
      },
      {
        heading: "Installing, updating and removing",
        body: "Plugins ▸ Browse plugins… shows RapidCAM's list, split into Official and Community: pick one and install it. Plugins ▸ Install from file… installs a plugin someone sent you, either the .js file or a .zip package. Before anything is installed, RapidCAM checks it and tells you what it adds; a plugin that fails the check is not installed, and you are told why.",
        tips: [
          "Plugins ▸ Manage plugins… lists what is installed. From there you can update a plugin, read what is new, check for updates, or remove one.",
          "RapidCAM checks for plugin updates at most once a day, and a message tells you when one is available. Nothing updates until you click Update.",
          "Plugins are kept by this browser, or by the desktop app. Clearing the site's data removes them, and a private window forgets them when it closes. If the browser will not keep them at all, the Plugins dialog says so.",
        ],
      },
      {
        heading: "What a plugin can and cannot reach",
        body: "Plugins run in a sandbox. They cannot open your files, use the internet or reach your rcamhub account. A part plugin sees only the numbers you type, the size and place of your stock, and whether you work in mm or inches. A command is given a copy of the shapes you selected when you run it, and nothing else of your design.",
        tips: [
          "The first time you run a command, RapidCAM asks whether it may read your selection. It asks again after the plugin updates.",
          "A command's whole change is one undo step. If it fails, nothing is changed.",
          "A command removes the constraints, dimensions and formulas on the shapes it changes, and the message afterwards says how many. Undo brings them back.",
          "A part or a command that runs longer than 4 seconds is stopped. A controller gets more time for a long program, up to a minute, and a tool library importer gets 10 seconds a file.",
        ],
        callout: {
          type: "warning",
          title: "The sandbox protects your computer, not your machine",
          text: "A plugin can still draw the wrong part or suggest a toolpath that cuts too deep, as any design can. Install plugins from people you trust, and check the preview and the toolpaths before you cut.",
        },
      },
      {
        heading: "Controllers from a plugin",
        body: "Every program a post plugin writes is compared with the GRBL program RapidCAM writes for the same job. Any difference in the moves, coordinates, feeds, spindle, coolant or tool is a pre-flight error naming the first line that differs. You can still click Export anyway, so read those errors before you do.",
        tips: [
          "A post plugin writes flat mill programs only. For a rotary job or stitch tiling, pick a built-in controller in Machine Settings.",
          "Laser and tufting machines never use a post plugin.",
          "If you remove the plugin your Machine Settings use, export tells you, and asks you to pick another controller.",
        ],
      },
      {
        heading: "Sharing designs that use a plugin",
        body: "A design never installs a plugin. Opening a design that contains a plugin part without that plugin still shows the part, drawn as it was saved, and its toolpaths cut as before. Only its settings cannot be changed: the part names the plugin it needs. When you send someone a design like that, send the plugin file too.",
        callout: {
          type: "tip",
          title: "Writing your own",
          text: "rapidcam.app/docs/plugins.md is the guide to writing a plugin, with worked examples of each kind.",
        },
      },
    ],
  },

  {
    id: "shortcuts-reference",
    title: "Keyboard Shortcuts & Power-User Reference",
    category: "Shortcuts",
    summary:
      "Complete reference for single-key drawing tools, document editing, and viewport controls.",
    keywords: ["shortcuts", "hotkeys", "keyboard", "cheatsheet", "f1", "ctrl", "single key"],
    sections: [
      {
        heading: "Single-Key CAD Drawing Tools",
        body: "Activate CAD tools instantly with single-key shortcuts:",
        table: {
          headers: ["Key", "Tool", "Action / Workflow"],
          // GENERATED from the tool reference table, not written out here. The
          // hand-written copy that used to live at this spot is precisely what
          // drifted — it advertised typed input for tools that had none and
          // missed it on three that had it. See src/tools/shortcuts.ts.
          rows: [
            ...toolReferenceRows(),
            // Not a tool, so not in that table: a modifier on the current selection.
            [
              "X",
              "Construction Toggle",
              "Toggle selected entities to non-machining reference lines.",
            ],
          ],
        },
      },
      {
        heading: "Geometric Constraints",
        body: "Constraints are applied from the CONSTRAINTS toolbar above the canvas — select the geometry, and the ones that fit it appear; click one to add it. There are no single-key constraint shortcuts: every letter is already a drawing tool, so pressing one would switch tools instead.",
        table: {
          headers: ["Glyph", "Constraint", "Entity Selection"],
          rows: [
            ["+", "Coincident", "Select 2 points or a point + circle centre."],
            ["H", "Horizontal", "Select 1 line or 2 points."],
            ["V", "Vertical", "Select 1 line or 2 points."],
            ["∥", "Parallel", "Select 2 lines."],
            ["⟂", "Perpendicular", "Select 2 lines."],
            ["=", "Equal Length / Radius", "Select 2 lines or 2 circles/arcs."],
            ["◎", "Concentric", "Select 2 circles/arcs."],
            ["T", "Tangent", "Select a line + circle/arc, or 2 circles/arcs."],
            ["↔", "Symmetric", "Select 2 points + a line to mirror about."],
            ["⚓", "Fixed", "Select geometry to lock it in place."],
          ],
        },
      },
      {
        heading: "Editing & Viewport Shortcuts",
        body: "Standard document management and view controls:",
        table: {
          headers: ["Shortcut", "Function"],
          rows: [
            ["F1", "Open User Documentation & Help Guide modal."],
            ["?", "Open Quick Keyboard Shortcuts Overlay dialog."],
            ["Ctrl + Z", "Undo last operation or sketch edit."],
            ["Ctrl + Shift + Z", "Redo previously undone operation."],
            ["Ctrl + Y", "Redo — the same thing, for muscle memory from other apps."],
            ["Ctrl + N", "Start a new project (confirms first if there are unsaved changes)."],
            [
              "Ctrl + S",
              "Save the project. Once you have chosen a file it writes straight back to that file, with no dialog — the ● beside the project name clears when it lands.",
            ],
            [
              "Ctrl + Shift + S",
              "Save As: always asks where to write, and the project follows the new file.",
            ],
            ["Ctrl + O", "Open existing project or import DXF / SVG file."],
            ["Ctrl + A", "Select all geometry on active sketch layer."],
            ["Ctrl + C / Ctrl + V", "Copy / Paste selected entities with offset."],
            ["Ctrl + D", "Duplicate selection in place."],
            ["Ctrl + J", "Join selected open chains into closed polylines."],
            [
              "Ctrl + Shift + J",
              "Explode rects and polylines into lines/arcs, text into outlines.",
            ],
            ["Ctrl + G", "Make Block — freeze the selection into a rigid block."],
            ["Ctrl + E", "Edit Block — unfreeze to edit members, then Finish re-freezes."],
            ["Escape", "Leave the block you are editing — one level per press."],
            ["Double-click", "Step into the block under the cursor (again for a nested child)."],
            ["Ctrl + Shift + G", "Explode Block — dissolve a block back to plain geometry."],
            ["Ctrl + B", "Design Tree to the left of the drawing, or back in the panel."],
            ["Delete / Backspace", "Delete selected entities or constraints."],
            ["Space + Drag", "Pan viewport canvas."],
            ["Middle-drag", "Pan the canvas — the same gesture as every other CAD app."],
            ["Right-drag", "Turn the view. Shift + middle-drag does the same."],
            ["Y", "Show or hide the cuts in the drawing."],
            [
              "Middle double-click",
              "Fit the whole drawing in the window (Zoom Extents). The reflex for when the drawing has gone off screen.",
            ],
            ["Mouse Wheel", "Zoom in / out at cursor location."],
            ["Two-finger scroll", "Pan on a touchpad. Pinch to zoom."],
            ["Escape", "Cancel active tool / Deselect all / Return to Select tool."],
          ],
        },
      },
    ],
  },
];
