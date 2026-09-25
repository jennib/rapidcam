# Exporting to Ruida DSP Controllers (.rd) [EXPERIMENTAL]

RapidCAM includes experimental support for exporting toolpaths directly to the **Ruida DSP** binary format (`.rd`), the native machine language of Ruida RDC6442, RDC6445, and compatible CO₂ / fiber laser controllers.

Unlike conventional laser cutters driven by GRBL, Smoothieware, Marlin, or LinuxCNC, Ruida controllers **do not use G-code**. They execute a proprietary, bit-scrambled binary bytecode stream.

---

> [!WARNING]
> **EXPERIMENTAL FEATURE — HARDWARE SAFETY WARNING**
>
> Ruida export is **experimental** and reverse-engineered from public protocol documentation (including [MeerK40t](https://github.com/meerk40t/meerk40t) and the [kkaempf/ruida](https://github.com/kkaempf/ruida) command reference).
>
> **ALWAYS perform a physical frame/dry run with the laser tube power switch OFF** before executing any job on physical machinery. Unverified binary commands sent to high-power laser equipment can cause head collisions, unexpected firing, fire hazards, or serious personal injury.

---

## Hardware Safety & Pre-Flight Checklist

Before running any exported `.rd` file on a physical laser:

1. **Verify Machine Bed Limits**:
   Ensure your document's Sheet/Bed dimensions match your physical machine bed. RapidCAM's laser pre-flight linter will block export if any cut, score, engrave, or fill geometry exceeds the bed perimeter.

2. **Configure Homing Corner**:
   Most Ruida lasers home to the **Top-Right** corner (`X max, Y max`), while others home to **Top-Left** or **Bottom-Left**. Open **Post Settings** (gear icon beside the post selector in the CAM toolbar), select **Ruida DSP**, and set the **Controller homing corner** matching your physical controller configuration.

3. **Inspect with an Independent Viewer**:
   Before loading the file onto your laser cutter, open the exported `.rd` file in an independent tool such as [MeerK40t](https://github.com/meerk40t/meerk40t) or RDWorks to verify layer speeds, power levels, and coordinate placement.

4. **Physical Framing Protocol**:
   - Save the `.rd` file to a FAT32-formatted USB thumb drive (U-Disk).
   - Insert the drive into the Ruida controller's USB port and copy/select the file via the controller keypad.
   - **Switch OFF the laser tube power supply switch** (or disable high-voltage enable).
   - Press the physical **Frame / Trace** button on the Ruida control panel.
   - Observe the visible red pointer diode as it traces the bounding box of the cut. Confirm that the laser head does not hit clamps, honeycombs, or frame limits.
   - Verify that exhaust fans and air assist systems are active.
   - Only switch ON laser power once the dry run has verified alignment and clear travel.

---

## Supported Operations

The Ruida binary post-processor supports the standard suite of 2D laser operations in rcam:

| Operation | Implementation | Ruida Bytecode |
|---|---|---|
| **Vector Cut** | Absolute line segments following closed/open contours with optional kerf offset | `0xA8` (Cut Absolute) at commanded cut speed & power |
| **Vector Engrave / Score** | Centerline marking with reduced power and higher feedrate | `0xA8` (Cut Absolute) at marking speed & power |
| **Area Fill Engrave** | Horizontal bidirectional scanline rastering of closed regions | Alternating scan passes with rapid moves (`0x88`) and cut pulses (`0xA8`) |
| **Greyscale Raster** | Pixel-by-pixel power modulation from imported photographic images | Scanlines with dynamic power scaling (`0xC6 01` / `0xC6 02`) |
| **Air Assist** | Per-operation air solenoid activation | `0xCA 01 13` (Air ON) / `0xCA 01 12` (Air OFF) |

---

## Technical Protocol Specifications

For developers, contributors, and technical operators reviewing the output bytecode:

- **Coordinate Encoding**:
  Coordinates are signed 32-bit integers stored in **micrometers** ($1\text{ mm} = 1000\ \mu\text{m}$). Coordinates are serialized using Ruida's 5-byte base-127 variable-length encoding (`encode32`), where the high bit (bit 7) is clear on all data bytes.
- **Power Encoding**:
  Laser power percentages ($0\% \dots 100\%$) are mapped to a 14-bit integer range ($0 \dots 16383$), packed into two 7-bit bytes via `encode14`.
- **Feedrates**:
  Feed velocities are encoded in micrometers per second ($\mu\text{m/s}$). Rapid travel moves default to $200\text{ mm/s}$ ($200{,}000\ \mu\text{m/s}$).
- **Bit-Swizzle Scrambler**:
  Ruida `.rd` files are obfuscated with a symmetric bit-permutation algorithm using XOR, circular shifts, and a magic key byte (`0x88` standard). The implementation lives in [`src/cam/dsp/ruida/ruidaScramble.ts`](../src/cam/dsp/ruida/ruidaScramble.ts) and is verified against upstream decoders.
- **Opcode Summary**:
  - `0x88`: Move Absolute (rapid travel)
  - `0xA8`: Cut Absolute (active beam move)
  - `0xC9 02`: Feed velocity setting
  - `0xC6 01` / `0xC6 02`: Minimum and Maximum Laser Power 1
  - `0xCA 01 13` / `0xCA 01 12`: Air assist enable / disable
  - `0xE6 01`: Absolute coordinate mode
  - `0xE7 03` / `0xE7 07`: Job process bounding box limits
  - `0xD7`: End of File marker

---

## Known Limitations

- **Network Senders**: Web-based network G-code senders (such as gSender or ncSender) do not support binary DSP streams. When Ruida DSP is selected, direct "Send to Machine" is disabled; export via file download (`.rd`) for transfer via USB drive or Ruida RDWorks network bridge.
- **Rotary Laser**: Rotary wrapping for Ruida is not yet implemented. For rotary engraving on cylindrical objects, use GRBL-based laser configurations with axis substitution.
