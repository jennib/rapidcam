/**
 * Ruida DSP (.rd) laser post-processor definition.
 */

import type { LaserBinaryPost } from "../../laserposts/base";
import type { CADDocument } from "../../../model/document";
import type { CAMOperation } from "../../types";
import { encodeRuidaProgram, type RuidaEncoderOptions } from "./ruidaEncoder";

export const RUIDA_POST: LaserBinaryPost = {
  id: "ruida",
  name: "Ruida DSP (.rd) [EXPERIMENTAL]",
  format: "binary",
  extension: "rd",
  mimeType: "application/octet-stream",
  kerfCompensated: true,
  isExperimental: true,
  encode(doc: CADDocument, ops: CAMOperation[], opts?: Record<string, unknown>): Uint8Array {
    return encodeRuidaProgram(doc, ops, opts as RuidaEncoderOptions);
  },
};
