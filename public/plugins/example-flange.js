// An example RapidCAM plugin: a round flange with a ring of bolt holes.
//
// Install it from Insert > Plugins… > Install from file…, then find
// "Bolt-circle flange" in the Insert menu. The guide that explains every call
// used here is at https://rapidcam.app/docs/plugins.md.
//
// A plugin is one plain JavaScript file that calls definePlugin once. It runs
// in a sandbox: no network, no files, no access to the rest of the app.

definePlugin({
  id: "example.flange",
  name: "Example flange",
  version: "1.0.0",
  author: "RapidCAM",
  description: "A worked example of the plugin API.",
  generators: [
    {
      id: "bolt-circle-flange",
      name: "Bolt-circle flange",
      description: "A round plate with a centre bore and a ring of bolt holes",
      build(s) {
        // Parameters. Each one becomes a field in the part's dialog, and the
        // part can be edited later by changing them. "len" marks a length, so
        // the dialog shows it in the user's unit (mm or inches).
        const diameter = s.param("diameter", 120, { min: 20, max: 2000, unit: "len", label: "Outside diameter" });
        const bore = s.param("bore", 40, { min: 0, max: 1900, unit: "len", label: "Centre bore" });
        const holes = s.param("holes", 6, { min: 2, max: 64, int: true, label: "Bolt holes" });
        const holeDia = s.param("holeDiameter", 8, { min: 1, max: 200, unit: "len", label: "Bolt hole diameter" });
        const pitch = s.param("pitch", 90, { min: 5, max: 1990, unit: "len", label: "Bolt circle diameter" });

        const centre = { x: 0, y: 0 };

        // key() names the next shape, so toolpaths attached to it survive when
        // the part is edited and its shapes are rebuilt.
        s.key("outline");
        const outline = s.circle(centre, diameter / 2);

        const cutouts = [];
        if (bore > 0) {
          s.key("bore");
          cutouts.push(s.circle(centre, bore / 2));
        }
        for (let i = 0; i < holes; i++) {
          const a = (i * 2 * Math.PI) / holes;
          s.key(`hole-${i}`);
          cutouts.push(
            s.circle({ x: (pitch / 2) * Math.cos(a), y: (pitch / 2) * Math.sin(a) }, holeDia / 2),
          );
        }

        // Notes appear under the fields while the user types.
        if (pitch / 2 + holeDia / 2 > diameter / 2) {
          s.note(`The bolt holes run off the edge: make the bolt circle under ${s.len(diameter - holeDia)}.`);
        }
        if (bore > 0 && pitch / 2 - holeDia / 2 < bore / 2) {
          s.note("The bolt holes cut into the centre bore.");
        }

        // Suggested toolpaths, created on insert if the user leaves
        // "Create toolpaths" ticked. "through" means the full stock thickness.
        s.suggestOp({
          name: "Flange holes",
          kind: "profile-inside",
          targets: cutouts,
          depth: "through",
          toolDiameter: Math.min(6, holeDia / 2),
        });
        s.suggestOp({ name: "Flange outline", kind: "profile-outside", targets: [outline], depth: "through" });

        return [outline, ...cutouts];
      },
    },
  ],
});
