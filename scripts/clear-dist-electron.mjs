/**
 * Empties `dist-electron/` in the current directory, so the desktop shell is compiled into
 * a clean folder. `tsc` writes only the files it compiles and never removes one, so a file
 * from a deleted module outlived its source and sat in the output. electron-builder packs
 * all of `dist-electron/**`, so that file shipped. Run from the package root by
 * `desktop:build`, before `tsc -p electron/tsconfig.json`.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";

rmSync(join(process.cwd(), "dist-electron"), { recursive: true, force: true });
