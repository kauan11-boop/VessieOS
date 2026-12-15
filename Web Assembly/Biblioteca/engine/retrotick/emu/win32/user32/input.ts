import type { Emulator } from '../../emulator';
import { loadSettings, getKeyboardLayout } from '../../../regional-settings';

export function registerInput(emu: Emulator): void {
  const user32 = emu.registerDll('USER32.DLL');

  // Mouse capture
  user32.register('SetCapture', 1, () => {
    const hwnd = emu.readArg(0);
    console.log(`[SetCapture] hwnd=0x${hwnd.toString(16)}`);
    emu.capturedWindow = hwnd;
    return 0;
  });

  user32.register('ReleaseCapture', 0, () => {
    emu.capturedWindow = 0;
    return 1;
  });

  user32.register('GetCapture', 0, () => {
    return emu.capturedWindow;
  });

  user32.register('GetCursorPos', 1, () => {
    const ptr = emu.readArg(0);
    emu.memory.writeU32(ptr, 0);
    emu.memory.writeU32(ptr + 4, 0);
    return 1;
  });

  user32.register('SetCursor', 1, () => {
    const hCursor = emu.readArg(0);
    const prev = emu.currentCursor;
    const cursorInfo2 = emu.handles.get<{ css?: string }>(hCursor);
    console.log(`[SetCursor] hCursor=0x${hCursor.toString(16)} css=${cursorInfo2?.css}`);
    emu.currentCursor = hCursor;
    const cursorInfo = emu.handles.get<{ css?: string }>(hCursor);
    if (emu.canvas) {
      const css = cursorInfo?.css || 'default';
      emu.canvas.style.cursor = css;
      if (emu.canvas.parentElement) {
        emu.canvas.parentElement.style.cursor = css;
      }
    }
    return prev;
  });
  user32.register('GetCursor', 0, () => emu.currentCursor);
  user32.register('ShowCursor', 1, () => 1);
  user32.register('GetKeyState', 1, () => {
    const vk = emu.readArg(0) & 0xFF;
    return emu.keyStates.has(vk) ? 0x8000 : 0;
  });
  user32.register('GetAsyncKeyState', 1, () => {
    const vk = emu.readArg(0) & 0xFF;
    return emu.keyStates.has(vk) ? 0x8000 : 0;
  });
  // GetKeyboardState(lpKeyState) — fills 256-byte array with key states
  user32.register('GetKeyboardState', 1, () => {
    const ptr = emu.readArg(0);
    for (let i = 0; i < 256; i++) {
      emu.memory.writeU8(ptr + i, emu.keyStates.has(i) ? 0x80 : 0);
    }
    return 1;
  });

  // MapVirtualKey[A/W/ExA] — scan code set 1 tables. BASE: generic VK
  // (VK_CONTROL/VK_MENU); EXT: E0-prefixed keys (right modifiers, nav cluster).
  const MAPVK_VK_TO_VSC = 0;
  const MAPVK_VSC_TO_VK = 1;
  const MAPVK_VK_TO_CHAR = 2;
  const MAPVK_VSC_TO_VK_EX = 3;
  const MAPVK_VK_TO_VSC_EX = 4;
  const SCAN_TO_VK_BASE: Record<number, number> = {
    0x01: 0x1B, 0x02: 0x31, 0x03: 0x32, 0x04: 0x33, 0x05: 0x34, 0x06: 0x35, 0x07: 0x36, 0x08: 0x37, 0x09: 0x38, 0x0A: 0x39, 0x0B: 0x30,
    0x0C: 0xBD, 0x0D: 0xBB, 0x0E: 0x08, 0x0F: 0x09,
    0x10: 0x51, 0x11: 0x57, 0x12: 0x45, 0x13: 0x52, 0x14: 0x54, 0x15: 0x59, 0x16: 0x55, 0x17: 0x49, 0x18: 0x4F, 0x19: 0x50,
    0x1A: 0xDB, 0x1B: 0xDD, 0x1C: 0x0D, 0x1D: 0x11,
    0x1E: 0x41, 0x1F: 0x53, 0x20: 0x44, 0x21: 0x46, 0x22: 0x47, 0x23: 0x48, 0x24: 0x4A, 0x25: 0x4B, 0x26: 0x4C,
    0x27: 0xBA, 0x28: 0xDE, 0x29: 0xC0, 0x2A: 0xA0, 0x2B: 0xDC,
    0x2C: 0x5A, 0x2D: 0x58, 0x2E: 0x43, 0x2F: 0x56, 0x30: 0x42, 0x31: 0x4E, 0x32: 0x4D,
    0x33: 0xBC, 0x34: 0xBE, 0x35: 0xBF, 0x36: 0xA1, 0x37: 0x6A, 0x38: 0x12, 0x39: 0x20, 0x3A: 0x14,
    0x3B: 0x70, 0x3C: 0x71, 0x3D: 0x72, 0x3E: 0x73, 0x3F: 0x74, 0x40: 0x75, 0x41: 0x76, 0x42: 0x77, 0x43: 0x78, 0x44: 0x79,
    0x45: 0x90, 0x46: 0x91,
    0x47: 0x67, 0x48: 0x68, 0x49: 0x69, 0x4A: 0x6D, 0x4B: 0x64, 0x4C: 0x65, 0x4D: 0x66, 0x4E: 0x6B,
    0x4F: 0x61, 0x50: 0x62, 0x51: 0x63, 0x52: 0x60, 0x53: 0x6E,
    0x57: 0x7A, 0x58: 0x7B,
  };
  const SCAN_TO_VK_EXT: Record<number, number> = {
    0x1C: 0x0D, 0x1D: 0xA3, 0x35: 0x6F, 0x37: 0x2C, 0x38: 0xA5,
    0x47: 0x24, 0x48: 0x26, 0x49: 0x21, 0x4B: 0x25, 0x4D: 0x27,
    0x4F: 0x23, 0x50: 0x28, 0x51: 0x22, 0x52: 0x2D, 0x53: 0x2E,
    0x5B: 0x5B, 0x5C: 0x5C, 0x5D: 0x5D,
  };
  const scanToVK = (uCode: number, extended: boolean): number => {
    const scan = uCode & 0x7F;
    if (extended) return SCAN_TO_VK_EXT[scan] ?? SCAN_TO_VK_BASE[scan] ?? 0;
    return SCAN_TO_VK_BASE[scan] ?? 0;
  };
  const vkToScan = (vk: number, extended: boolean): number => {
    if (extended) {
      for (const [scanStr, extVk] of Object.entries(SCAN_TO_VK_EXT)) {
        if (extVk === vk) return Number(scanStr) | 0x100;
      }
    }
    for (const [scanStr, baseVk] of Object.entries(SCAN_TO_VK_BASE)) {
      if (baseVk === vk) return Number(scanStr);
    }
    return 0;
  };
  const mapVirtualKeyImpl = (): number => {
    const uCode = emu.readArg(0);
    const uMapType = emu.readArg(1);
    if (uMapType === MAPVK_VK_TO_CHAR) {
      const layout = getKeyboardLayout(loadSettings().keyboardLayout);
      for (const [ch, info] of layout.charToVK) {
        if (info.vk === uCode && !info.shift) return ch.charCodeAt(0);
      }
      return 0;
    }
    if (uMapType === MAPVK_VK_TO_VSC) return vkToScan(uCode & 0xFF, false);
    if (uMapType === MAPVK_VSC_TO_VK) return scanToVK(uCode & 0xFF, false);
    if (uMapType === MAPVK_VSC_TO_VK_EX) return scanToVK(uCode, (uCode & 0x100) !== 0);
    if (uMapType === MAPVK_VK_TO_VSC_EX) return vkToScan(uCode & 0xFF, true);
    return 0;
  };
  user32.register('MapVirtualKeyA', 2, mapVirtualKeyImpl);

  user32.register('MapVirtualKeyW', 2, mapVirtualKeyImpl);
  // MapVirtualKeyExA(uCode, uMapType, dwhkl) — HKL arg accepted; current layout used
  user32.register('MapVirtualKeyExA', 3, mapVirtualKeyImpl);

  // GetKeyNameText[A/W](lParam, lpString, nSize): bits 0-15 scan code,
  // bit 24 = extended (E0), bit 30 = previous-key state, bit 31 = transition.
  const VK_KEY_NAMES: Record<number, string> = {
    0x08: 'Backspace', 0x09: 'Tab', 0x0D: 'Enter', 0x1B: 'Escape', 0x20: 'Space',
    0x21: 'Page Up', 0x22: 'Page Down', 0x23: 'End', 0x24: 'Home',
    0x25: 'Left Arrow', 0x26: 'Up Arrow', 0x27: 'Right Arrow', 0x28: 'Down Arrow',
    0x2C: 'Print Screen', 0x2D: 'Insert', 0x2E: 'Delete',
    0x5B: 'Left Windows', 0x5C: 'Right Windows', 0x5D: 'Menu',
    0x90: 'Num Lock', 0x91: 'Scroll Lock', 0xA0: 'Left Shift', 0xA1: 'Right Shift',
    0xA2: 'Left Ctrl', 0xA3: 'Right Ctrl', 0xA4: 'Left Alt', 0xA5: 'Right Alt',
    0x6A: 'Numpad *', 0x6B: 'NumPad +', 0x6D: 'NumPad -', 0x6E: 'NumPad .', 0x6F: 'NumPad /',
  };
  const getKeyNameTextImpl = (wide: boolean): number => {
    const lParam = emu.readArg(0);
    const buf = emu.readArg(1);
    const nSize = emu.readArg(2);
    if (!buf || nSize <= 0) return 0;
    const vk = scanToVK(lParam & 0xFFFF, (lParam & (1 << 24)) !== 0);
    if (!vk) return 0;
    let name = VK_KEY_NAMES[vk] ?? '';
    if (!name) {
      if (vk >= 0x70 && vk <= 0x7B) name = 'F' + (vk - 0x70 + 1);
      else if (vk === 0x10) name = 'Shift';
      else if (vk === 0x11) name = 'Ctrl';
      else if (vk === 0x12) name = 'Alt';
      else if (vk >= 0x60 && vk <= 0x69) name = 'NumPad' + (vk - 0x60);
      else if (vk >= 0x41 && vk <= 0x5A) name = String.fromCharCode(vk + 0x20);
      else if (vk >= 0x30 && vk <= 0x39) name = String.fromCharCode(vk);
      else return 0;
    }
    const count = Math.min(name.length, nSize - 1);
    for (let i = 0; i < count; i++) {
      if (wide) emu.memory.writeU16(buf + i * 2, name.charCodeAt(i));
      else emu.memory.writeU8(buf + i, name.charCodeAt(i));
    }
    if (wide) emu.memory.writeU16(buf + count * 2, 0);
    else emu.memory.writeU8(buf + count, 0);
    return count;
  };
  user32.register('GetKeyNameTextW', 3, () => getKeyNameTextImpl(true));
  user32.register('GetKeyNameTextA', 3, () => getKeyNameTextImpl(false));

  // ToUnicode(uVirtKey, uScanCode, lpKeyState, pwchBuff, cchBuff, wFlags) → count of
  // WCHARs written, 0 if the key has no translation. Dead-key sequences (-1) are not
  // modelled (layout charToVK has no dead-key flag); the base char is returned.
  user32.register('ToUnicode', 6, () => {
    const vk = emu.readArg(0) & 0xFF;
    const keyStatePtr = emu.readArg(2);
    const buf = emu.readArg(3);
    const cchBuff = emu.readArg(4);
    if (!buf || cchBuff <= 0) return 0;
    const stateByte = (code: number): number =>
      keyStatePtr ? emu.memory.readU8(keyStatePtr + code) : (emu.keyStates.has(code) ? 0x80 : 0);
    const shiftDown = (stateByte(0x10) & 0x80) !== 0 || (stateByte(0xA0) & 0x80) !== 0 || (stateByte(0xA1) & 0x80) !== 0;
    const capsOn = (stateByte(0x14) & 0x01) !== 0;
    let ch: string | null = null;
    if (vk >= 0x41 && vk <= 0x5A) {
      ch = String.fromCharCode(shiftDown !== capsOn ? vk : vk + 0x20);
    } else {
      const layout = getKeyboardLayout(loadSettings().keyboardLayout);
      for (const [c, info] of layout.charToVK) {
        if (info.vk === vk && info.shift === shiftDown) { ch = c; break; }
      }
      if (!ch) {
        for (const [c, info] of layout.charToVK) {
          if (info.vk === vk && !info.shift) { ch = c; break; }
        }
      }
    }
    if (!ch) {
      if (vk === 0x0D) ch = '\r';
      else if (vk === 0x08) ch = '\b';
      else if (vk === 0x09) ch = '\t';
      else if (vk === 0x1B) ch = '\x1B';
      else return 0;
    }
    const count = Math.min(ch.length, cchBuff);
    for (let i = 0; i < count; i++) emu.memory.writeU16(buf + i * 2, ch.charCodeAt(i));
    return count;
  });

  // VkKeyScanA(ch) → low byte = VK code, high byte = shift state; -1 if not found
  user32.register('VkKeyScanA', 1, () => {
    const ch = emu.readArg(0) & 0xFF;
    // Map ASCII characters to virtual key codes
    if (ch >= 0x61 && ch <= 0x7A) return ch - 0x20; // a-z → VK_A-VK_Z (0x41-0x5A)
    if (ch >= 0x41 && ch <= 0x5A) return 0x0100 | ch; // A-Z → shift + VK_A-VK_Z
    if (ch >= 0x30 && ch <= 0x39) return ch; // 0-9
    if (ch === 0x20) return 0x20; // space
    if (ch === 0x0D) return 0x0D; // enter
    if (ch === 0x1B) return 0x1B; // escape
    if (ch === 0x09) return 0x09; // tab
    if (ch === 0x08) return 0x08; // backspace
    return -1;
  });

  // GetKeyboardLayout(idThread) — return HKL for configured layout
  user32.register('GetKeyboardLayout', 1, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });

  // LoadKeyboardLayoutA/W(pwszKLID, Flags) — return current HKL
  user32.register('LoadKeyboardLayoutW', 2, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });
  user32.register('LoadKeyboardLayoutA', 2, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });

  // ActivateKeyboardLayout(HKL, Flags) — return previous HKL
  user32.register('ActivateKeyboardLayout', 2, () => {
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    return layout.hkl;
  });

  // GetKeyboardLayoutList(nBuff, lpList) - returns count of keyboard layouts
  user32.register('GetKeyboardLayoutList', 2, () => {
    const nBuff = emu.readArg(0);
    const lpList = emu.readArg(1);
    const layout = getKeyboardLayout(loadSettings().keyboardLayout);
    if (nBuff > 0 && lpList) {
      emu.memory.writeU32(lpList, layout.hkl);
    }
    return 1; // one layout
  });

  // GetKeyboardType(nTypeFlag): 0=type(4=enhanced), 1=subtype(0), 2=numFuncKeys(12)
  user32.register('GetKeyboardType', 1, () => {
    const nTypeFlag = emu.readArg(0);
    if (nTypeFlag === 0) return 4;   // IBM enhanced (101/102-key)
    if (nTypeFlag === 1) return 0;   // subtype (OEM dependent)
    if (nTypeFlag === 2) return 12;  // number of function keys
    return 0;
  });

  // GetKeyboardLayoutNameW(pwszKLID) → BOOL — writes "00000409" etc
  user32.register('GetKeyboardLayoutNameW', 1, () => {
    const pwszKLID = emu.readArg(0);
    if (pwszKLID) {
      const layout = getKeyboardLayout(loadSettings().keyboardLayout);
      const name = layout.hkl.toString(16).padStart(8, '0');
      for (let i = 0; i < name.length; i++) emu.memory.writeU16(pwszKLID + i * 2, name.charCodeAt(i));
      emu.memory.writeU16(pwszKLID + name.length * 2, 0);
    }
    return 1;
  });

  // --- Raw input (UnityPlayer registers mouse/keyboard raw devices) ---
  // Devices registered via RegisterRawInputDevices are remembered so
  // GetRawInputDeviceList/GetRawInputDeviceInfoW stay self-consistent.
  // No RAWINPUT packets are ever synthesized (headless): the data APIs
  // report an empty queue instead of fabricating movement/buttons.
  interface RawDevice { usagePage: number; usage: number; flags: number; hwndTarget: number; handle: number; type: number }
  const rawDevices: RawDevice[] = [];
  const rawByHandle = new Map<number, RawDevice>();
  let nextRawHandle = 0x1000;
  const rawTypeOf = (usagePage: number, usage: number): number => {
    if (usagePage === 0x01 && usage === 0x02) return 0; // RIM_TYPEMOUSE
    if (usagePage === 0x01 && usage === 0x06) return 1; // RIM_TYPEKEYBOARD
    return 2; // RIM_TYPEHID
  };

  // RegisterRawInputDevices(pRawInputDevices, uiNumDevices, cbSize) → BOOL
  // RAWINPUTDEVICE (x86): USHORT usUsagePage, USHORT usUsage, DWORD dwFlags, HWND hwndTarget (12 bytes)
  user32.register('RegisterRawInputDevices', 3, () => {
    const pDevices = emu.readArg(0);
    const numDevices = emu.readArg(1);
    const cbSize = emu.readArg(2);
    if (!pDevices || numDevices === 0 || cbSize < 12) return 0;
    const RIDEV_REMOVE = 0x00000001;
    for (let i = 0; i < numDevices; i++) {
      const ptr = pDevices + i * cbSize;
      const usagePage = emu.memory.readU16(ptr);
      const usage = emu.memory.readU16(ptr + 2);
      const flags = emu.memory.readU32(ptr + 4);
      const hwndTarget = emu.memory.readU32(ptr + 8);
      const existingIdx = rawDevices.findIndex(d => d.usagePage === usagePage && d.usage === usage && d.hwndTarget === hwndTarget);
      if (flags & RIDEV_REMOVE) {
        if (existingIdx >= 0) {
          rawByHandle.delete(rawDevices[existingIdx].handle);
          rawDevices.splice(existingIdx, 1);
        }
        continue;
      }
      if (existingIdx >= 0) {
        rawDevices[existingIdx].flags = flags;
      } else {
        const dev: RawDevice = { usagePage, usage, flags, hwndTarget, handle: (nextRawHandle += 4), type: rawTypeOf(usagePage, usage) };
        rawDevices.push(dev);
        rawByHandle.set(dev.handle, dev);
      }
    }
    return 1;
  });

  // GetRawInputDeviceList(pRawInputDeviceList, puiNumDevices, cbSize) → UINT
  // RAWINPUTDEVICELIST (x86): HANDLE hDevice, DWORD dwType (8 bytes)
  user32.register('GetRawInputDeviceList', 3, () => {
    const pList = emu.readArg(0);
    const pNum = emu.readArg(1);
    const cbSize = emu.readArg(2);
    if (!pNum || cbSize !== 8) return -1;
    const needed = rawDevices.length;
    if (!pList) {
      emu.memory.writeU32(pNum, needed);
      return needed;
    }
    if (emu.memory.readU32(pNum) < needed) {
      emu.memory.writeU32(pNum, needed);
      return -1;
    }
    for (let i = 0; i < needed; i++) {
      emu.memory.writeU32(pList + i * 8, rawDevices[i].handle);
      emu.memory.writeU32(pList + i * 8 + 4, rawDevices[i].type);
    }
    emu.memory.writeU32(pNum, needed);
    return needed;
  });

  // GetRawInputBuffer(pData, pcbSize, cbSizeHeader) → UINT (# of RAWINPUT processed, -1 on error)
  user32.register('GetRawInputBuffer', 3, () => {
    const pData = emu.readArg(0);
    const pcbSize = emu.readArg(1);
    const cbHeader = emu.readArg(2);
    if (!pcbSize) return -1;
    if (!pData) {
      emu.memory.writeU32(pcbSize, 0); // no queued input
      return 0;
    }
    if (emu.memory.readU32(pcbSize) < cbHeader) {
      emu.memory.writeU32(pcbSize, 0);
      return -1;
    }
    emu.memory.writeU32(pcbSize, 0); // empty queue: 0 processed
    return 0;
  });

  // GetRawInputData(hRawInput, pData, pcbSize, cbSizeHeader) → UINT (bytes written or -1)
  user32.register('GetRawInputData', 4, () => {
    const pcbSize = emu.readArg(2);
    const cbHeader = emu.readArg(3);
    if (pcbSize) emu.memory.writeU32(pcbSize, cbHeader);
    return -1; // no RAWINPUT packet available to return
  });

  // GetRawInputDeviceInfoW(hDevice, uiCommand, pData, pcbSize) → UINT (bytes or -1)
  user32.register('GetRawInputDeviceInfoW', 4, () => {
    const hDevice = emu.readArg(0);
    const uiCommand = emu.readArg(1);
    const pData = emu.readArg(2);
    const pcbSize = emu.readArg(3);
    const dev = rawByHandle.get(hDevice);
    if (!dev) return -1;
    const RIDI_DEVICENAME = 0x20000007;
    const RIDI_DEVICEINFO = 0x2000000B;
    if (uiCommand === RIDI_DEVICENAME) {
      const name = dev.type === 0 ? '\\??\\HID#EmulatedMouse'
        : dev.type === 1 ? '\\??\\HID#EmulatedKeyboard'
        : '\\??\\HID#EmulatedDevice';
      const needed = (name.length + 1) * 2;
      if (!pcbSize) return -1;
      if (!pData) {
        emu.memory.writeU32(pcbSize, needed);
        return needed;
      }
      if (emu.memory.readU32(pcbSize) < needed) {
        emu.memory.writeU32(pcbSize, needed);
        return -1;
      }
      for (let i = 0; i < name.length; i++) emu.memory.writeU16(pData + i * 2, name.charCodeAt(i));
      emu.memory.writeU16(pData + name.length * 2, 0);
      emu.memory.writeU32(pcbSize, needed);
      return needed;
    }
    if (uiCommand === RIDI_DEVICEINFO) {
      // RID_DEVICE_INFO (x86): cbSize, dwType, union at +8.
      // mouse 20 (buttons+sampleRate), keyboard 36, hid 28.
      const structSize = dev.type === 0 ? 20 : dev.type === 1 ? 36 : 28;
      if (!pcbSize) return -1;
      if (!pData) {
        emu.memory.writeU32(pcbSize, structSize);
        return structSize;
      }
      if (emu.memory.readU32(pcbSize) < structSize) {
        emu.memory.writeU32(pcbSize, structSize);
        return -1;
      }
      for (let off = 0; off < structSize; off += 4) emu.memory.writeU32(pData + off, 0);
      emu.memory.writeU32(pData, structSize);
      emu.memory.writeU32(pData + 4, dev.type);
      emu.memory.writeU32(pData + 8, dev.handle); // dwId
      if (dev.type === 0) {
        emu.memory.writeU32(pData + 12, 3); // dwNumberOfButtons
        emu.memory.writeU32(pData + 16, 0); // dwSampleRate
      } else if (dev.type === 1) {
        emu.memory.writeU32(pData + 24, 12);  // dwNumberOfFunctionKeys
        emu.memory.writeU32(pData + 32, 101); // dwTotalNumberOfKeys
      } else {
        emu.memory.writeU16(pData + 24, dev.usagePage);
        emu.memory.writeU16(pData + 26, dev.usage);
      }
      emu.memory.writeU32(pcbSize, structSize);
      return structSize;
    }
    return -1;
  });

  // RegisterDeviceNotificationW(hRecipient, lpNotificationFilter, dwFlags) → HDEVNOTIFY
  user32.register('RegisterDeviceNotificationW', 3, () => {
    const recipient = emu.readArg(0);
    const filterPtr = emu.readArg(1);
    const flags = emu.readArg(2);
    if (!filterPtr) return 0;
    return emu.handles.alloc('devnotify', { recipient, flags });
  });

  // UnregisterDeviceNotification(hHandle) → BOOL
  user32.register('UnregisterDeviceNotification', 1, () => {
    const hHandle = emu.readArg(0);
    if (!emu.handles.get(hHandle)) return 0;
    emu.handles.free(hHandle);
    return 1;
  });

  // TrackMouseEvent(lpEventTrack) → BOOL. TRACKMOUSEEVENT (x86): cbSize, dwFlags,
  // hwndTrack, dwHoverTime (16 bytes). Hover/leave tracking is not synthesized
  // headless; the call itself succeeds so callers do not fall back/fail.
  user32.register('TrackMouseEvent', 1, () => {
    const ptr = emu.readArg(0);
    if (!ptr || emu.memory.readU32(ptr) !== 16) return 0;
    return 1;
  });

  // DragDetect(hwnd, pt) → BOOL. True only if the pointer moved beyond the drag
  // rectangle while the button is down and still down; no physical button/motion
  // is tracked headless, so this is FALSE (drag not confirmed).
  user32.register('DragDetect', 2, () => 0);
}
