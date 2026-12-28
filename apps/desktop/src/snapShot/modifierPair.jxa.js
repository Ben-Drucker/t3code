// CoreGraphics registers osascript as a foreground app; go background-only first to avoid a Dock tile.
// A key typed since the pair was last fully up means the overlap came from typing (rolled Shifts
// for consecutive capitals, or a lost key-up), not a deliberate press, so it does not trigger.
ObjC.import("AppKit");
$.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
ObjC.import("CoreGraphics");
ObjC.import("unistd");
// oxlint-disable-next-line no-unused-vars -- osascript calls run as the script entry point.
function run(argv) {
  const left = Number(argv[0]);
  const right = Number(argv[1]);
  const both = left | right;
  const doubleTap = argv[2] === "double-tap";
  let pressedAt = 0;
  let lastTap = 0;
  const keyDowns = () => $.CGEventSourceCounterForEventType(0, $.kCGEventKeyDown);
  let previousKeyDowns = Number(keyDowns());
  let active = false;
  let idleKeyDowns = keyDowns();
  console.log("ready");
  while ($.getppid() !== 1) {
    const flags = $.CGEventSourceFlagsState(0);
    if (!doubleTap) {
      const pressed = (flags & both) === both;
      if (pressed && !active && keyDowns() === idleKeyDowns) console.log("trigger");
      active = pressed;
      if ((flags & both) === 0) idleKeyDowns = keyDowns();
    } else {
      const now = Date.now();
      const currentKeyDowns = Number(keyDowns());
      const modifierFlags = flags & 0x1e0000;
      const optionOnly = modifierFlags === 0x80000 && (flags & both) !== both;
      if (currentKeyDowns !== previousKeyDowns || (modifierFlags !== 0 && !optionOnly)) {
        lastTap = 0;
        pressedAt = 0;
      } else if (optionOnly && !active) {
        pressedAt = now;
      } else if (!optionOnly && active) {
        if (pressedAt === 0 || now - pressedAt > 225) {
          lastTap = 0;
        } else if (lastTap !== 0 && now - lastTap <= 400) {
          console.log("trigger");
          lastTap = 0;
        } else {
          lastTap = now;
        }
        pressedAt = 0;
      }
      previousKeyDowns = currentKeyDowns;
      active = optionOnly;
    }
    delay(doubleTap ? 0.025 : 0.05);
  }
  return "orphaned";
}
