// A RapidCAM post-processor plugin: programs for Mach3 and UCCNC.
// Guide: https://rapidcam.app/docs/plugins.md#post-processors
//
// Everything here is data. RapidCAM still writes every move; this only says how
// the lines are spelled for these two controllers, and RapidCAM checks the
// result against its own GRBL program, move by move, before it is exported.
definePlugin({
  id: "rapidcam.mach3-post",
  name: "Mach3 / UCCNC post",
  version: "1.0.0",
  author: "RapidCAM",
  description: "Programs for Mach3 and UCCNC: parenthesis comments, T M6 tool changes and .tap files.",
  api: 2,
  posts: [
    {
      id: "mach3",
      name: "Mach3 / UCCNC",
      description: "Parenthesis comments, T M6 tool changes, .tap files",
      extension: "tap",
      decimals: 4,
      // Parenthesis comments: the style Mach3 and UCCNC programs are written in.
      comments: "parentheses",
      blocks: {
        // G91.1: arc I and J are measured from the arc's start point, which is
        // how RapidCAM writes them. Mach3 has a setting that makes them absolute
        // instead, and with it every arc would be cut in the wrong place.
        // G40 and G49 clear cutter and tool-length compensation left on from an
        // earlier program; G94 is feed per minute.
        programStart: ["G90 G94 G91.1 G40 G49 G17", "G21 (metric)"],
        toolChange: ["T[T] M6"],
        spindleOn: ["M3 S[S]"],
        programEnd: ["M30"],
      },
    },
  ],
});
