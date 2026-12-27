// いつ？どこ？ 完全オフライン QRコード生成モジュール（ISO/IEC 18004 / Byteモード / 誤り訂正M / V1〜V10）
// 外部APIへURLを送信せずブラウザ内で安全にマトリクス＆SVGを生成する。

// GF(256) 指数・対数テーブル（原始多項式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11d）
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// ISO/IEC 18004 Table 9（ECC Level M, Version 1..10）
// blocks: [ [blockCount, dataCodewordsPerBlock, ecCodewordsPerBlock], ... ]
const VERSION_SPECS = [
  null,
  { version: 1, totalData: 16, blocks: [[1, 16, 10]], align: [] },
  { version: 2, totalData: 28, blocks: [[1, 28, 16]], align: [6, 18] },
  { version: 3, totalData: 44, blocks: [[1, 44, 26]], align: [6, 22] },
  { version: 4, totalData: 64, blocks: [[2, 32, 18]], align: [6, 26] },
  { version: 5, totalData: 86, blocks: [[2, 43, 24]], align: [6, 30] },
  { version: 6, totalData: 108, blocks: [[4, 27, 16]], align: [6, 34] },
  { version: 7, totalData: 124, blocks: [[4, 31, 18]], align: [6, 22, 38] },
  { version: 8, totalData: 154, blocks: [[2, 38, 22], [2, 39, 22]], align: [6, 24, 42] },
  { version: 9, totalData: 182, blocks: [[3, 36, 22], [2, 37, 22]], align: [6, 26, 46] },
  { version: 10, totalData: 216, blocks: [[4, 43, 26], [1, 44, 26]], align: [6, 28, 50] },
];

function selectVersion(byteLen) {
  for (let v = 1; v < VERSION_SPECS.length; v += 1) {
    const spec = VERSION_SPECS[v];
    // Byteモード: モード4bit + 文字数(V1..9: 8bit, V10: 16bit) + データ8*byteLen
    const countBits = v <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLen * 8;
    if (neededBits <= spec.totalData * 8) {
      return spec;
    }
  }
  throw new Error('QRコードの最大長（約213バイト）を超えています。');
}

function encodeDataCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byteモード (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const maxBits = spec.totalData * 8;
  // 終端パターン（最大4bit）
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  // 8bit境界埋め
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) {
      byte = (byte << 1) | bits[i + j];
    }
    out.push(byte);
  }

  // パディングコード語（0xEC, 0x11 交互）
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (out.length < spec.totalData) {
    out.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  return out;
}

function interleaveBlocks(dataCodewords, spec) {
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (const [count, dataLen, ecLen] of spec.blocks) {
    for (let i = 0; i < count; i += 1) {
      const slice = dataCodewords.slice(offset, offset + dataLen);
      offset += dataLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, ecLen));
    }
  }

  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }
  const maxEcLen = Math.max(...ecBlocks.map((b) => b.length));
  for (let i = 0; i < maxEcLen; i += 1) {
    for (const block of ecBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }
  return result;
}

function computeFormatBits(maskPattern) {
  // ECC Level M = 00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0b10100110111 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0b1111100100101 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function buildBaseMatrix(spec) {
  const size = spec.version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // ファインダパターン（3隅）＋セパレータ
  const placeFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (isBorder || isCenter));
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // タイミングパターン
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // アライメントパターン
  const coords = spec.align;
  for (let i = 0; i < coords.length; i += 1) {
    for (let j = 0; j < coords.length; j += 1) {
      const r = coords[i];
      const c = coords[j];
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(r + dr, c + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // ダークモジュール
  setFunc(size - 8, 8, true);

  // フォーマット情報領域の予約
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunc(size - 1 - i, 8, false);
  }

  // バージョン情報（V7以上）
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  return { size, modules, isFunc };
}

function placeDataBits(modules, isFunc, codewords) {
  const size = modules.length;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = right - offset;
        if (isFunc[r][c]) continue;
        let dark = 0;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3];
          dark = (byte >>> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function maskCondition(pattern, r, c) {
  switch (pattern) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMaskAndFormat(baseModules, isFunc, pattern) {
  const size = baseModules.length;
  const out = baseModules.map((row) => Uint8Array.from(row));

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!isFunc[r][c] && maskCondition(pattern, r, c)) {
        out[r][c] ^= 1;
      }
    }
  }

  const fmt = computeFormatBits(pattern);
  // 左上周辺
  for (let i = 0; i <= 5; i += 1) out[8][i] = (fmt >>> (14 - i)) & 1;
  out[8][7] = (fmt >>> 8) & 1;
  out[8][8] = (fmt >>> 7) & 1;
  out[7][8] = (fmt >>> 6) & 1;
  for (let i = 9; i < 15; i += 1) out[14 - i][8] = (fmt >>> (14 - i)) & 1;

  // 左下・右上
  for (let i = 0; i < 7; i += 1) out[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
  for (let i = 7; i < 15; i += 1) out[8][size - 15 + i] = (fmt >>> (14 - i)) & 1;

  return out;
}

function calcPenalty(mat) {
  const n = mat.length;
  let penalty = 0;

  // 1. 同色連続（行・列）
  for (let r = 0; r < n; r += 1) {
    let runColor = mat[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (mat[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = mat[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = mat[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (mat[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = mat[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // 2. 2x2 同色ブロック
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // 3. 全体比率の偏り
  let darkCount = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (mat[r][c]) darkCount += 1;
    }
  }
  const ratio = (darkCount * 100) / (n * n);
  penalty += Math.floor(Math.abs(ratio - 50) / 5) * 10;

  return penalty;
}

/**
 * テキスト（URL等）から QRコードの2次元マトリクス（0/1）を生成する
 * @param {string} text
 * @returns {{ version: number, size: number, modules: Uint8Array[] }}
 */
export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const spec = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, spec);
  const finalCodewords = interleaveBlocks(dataCodewords, spec);
  const { size, modules, isFunc } = buildBaseMatrix(spec);
  placeDataBits(modules, isFunc, finalCodewords);

  let bestMat = null;
  let bestPenalty = Infinity;
  for (let p = 0; p < 8; p += 1) {
    const candidate = applyMaskAndFormat(modules, isFunc, p);
    const pen = calcPenalty(candidate);
    if (pen < bestPenalty) {
      bestPenalty = pen;
      bestMat = candidate;
    }
  }

  return { version: spec.version, size, modules: bestMat };
}

/**
 * 安全な DOM 生成（document.createElementNS、innerHTML不使用）で QRコードの SVG 要素を生成する
 * @param {string} text
 * @param {{ quietZone?: number, sizePx?: number }} [options]
 * @returns {SVGSVGElement}
 */
export function createQrSvgElement(text, { quietZone = 4, sizePx = 240 } = {}) {
  const { size, modules } = generateQrMatrix(text);
  const total = size + quietZone * 2;
  const ns = 'http://www.w3.org/2000/svg';

  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${total} ${total}`);
  svg.setAttribute('width', String(sizePx));
  svg.setAttribute('height', String(sizePx));
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'ページURLのQRコード');
  svg.setAttribute('shape-rendering', 'crispEdges');

  const bg = document.createElementNS(ns, 'rect');
  bg.setAttribute('width', String(total));
  bg.setAttribute('height', String(total));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  let pathData = '';
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        pathData += `M${c + quietZone},${r + quietZone}h1v1h-1z`;
      }
    }
  }

  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('fill', '#111111');
  svg.appendChild(path);

  return svg;
}
