/* ============================================================================
   DAIRYCOW LOGISTICS — MODULE XUẤT EXCEL CÔNG NỢ CƯỚC KHO (.XLSX / ECMA-376)
   - Tạo file Microsoft Excel (.xlsx) thật, mở mượt trên Excel & WPS Office
   - Không phụ thuộc thư viện CDN bên ngoài (hoạt động offline & trên JSC)
   - Bảo mật tuyệt đối: KHÔNG xuất Tên/SĐT/Địa chỉ/MXH/Mã nội bộ khách hàng
   ============================================================================ */
(function (root) {
  'use strict';

  function pad2(n) {
    return String(Math.floor(Math.max(0, Number(n) || 0))).padStart(2, '0');
  }

  function normalizeDateParts(dateStr) {
    const clean = String(dateStr || '').trim().slice(0, 10);
    const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y < 2000 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { y, mo, d, utcMs: Date.UTC(y, mo - 1, d) };
  }

  function buildFilename(vnParts) {
    const p = vnParts && vnParts.day && vnParts.month && vnParts.year
      ? vnParts
      : { day: new Date().getDate(), month: new Date().getMonth() + 1, year: new Date().getFullYear() };
    return `Bao_Cao_Cong_No_Cuoc_Kho_${pad2(p.day)}_${pad2(p.month)}_${p.year}.xlsx`;
  }

  function calcStorageDays(order, refDateStr) {
    if (!order || typeof order !== 'object') return 0;
    if (order.storageDays !== undefined && order.storageDays !== null && order.storageDays !== '') {
      const explicit = Number(order.storageDays);
      if (Number.isFinite(explicit) && explicit >= 0) return Math.round(explicit);
    }
    if (order.warehouseDays !== undefined && order.warehouseDays !== null && order.warehouseDays !== '') {
      const explicit = Number(order.warehouseDays);
      if (Number.isFinite(explicit) && explicit >= 0) return Math.round(explicit);
    }
    const ordParts = normalizeDateParts(order.date);
    const refParts = normalizeDateParts(refDateStr);
    if (!ordParts || !refParts) return 0;
    const diff = Math.floor((refParts.utcMs - ordParts.utcMs) / 86400000);
    return diff > 0 ? diff : 0;
  }

  function resolvePlatformName(order, normalizePlatformFn) {
    const raw = order && order.platform ? String(order.platform).trim() : '';
    if (!raw) return 'Khác';
    if (typeof normalizePlatformFn === 'function') {
      const norm = String(normalizePlatformFn(raw) || '').trim();
      return norm || 'Khác';
    }
    return raw;
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function stripSensitiveInfo(rawText, order) {
    let text = String(rawText || '');
    if (!text) return '';

    const ord = order && typeof order === 'object' ? order : {};

    // 1. Loại bỏ các cặp nhãn liên hệ MXH / SĐT / địa chỉ KỂ CẢ khi giá trị là URL hoặc email
    //    (negative lookahead ngăn nhãn rỗng "ăn" mất nhãn kế tiếp kiểu "SĐT Zalo: bimat_zl" hay "FB: WeChat: wx_bimat")
    const labelPat = '(?:facebook|fb|zalo|wechat|wx|sđt|sdt|đt|tel|phone|hotline|email|mail|liên\\s*hệ|lien\\s*he|lh|địa\\s*chỉ|dia\\s*chi)';
    const nextLabelGuard = `(?!${labelPat}(?:\\s*[:=\\-]|(?=[\\s,;()|\\/]|$)))`;
    text = text
      .replace(new RegExp(`${labelPat}\\s*[:=\\-]\\s*${nextLabelGuard}[^\\s,;()|]+`, 'gi'), ' ')
      .replace(new RegExp(`(?:^|[\\s,;()|\\/])${labelPat}\\s+${nextLabelGuard}[^\\s,;()|]+`, 'gi'), ' ');

    // 2. Loại bỏ URL & email còn sót lại (không có nhãn đi trước)
    text = text
      .replace(/(?:https?:\/\/|www\.|fb\.com\/|facebook\.com\/|zalo\.me\/)\S+/gi, ' ')
      .replace(/\S+@\S+\.\S+/g, ' ');

    // 3. Loại bỏ chính xác các trường định danh khách hàng nếu vô tình dính trong tên hàng hóa
    const exactSecrets = [];
    if (ord.customer && String(ord.customer).trim().length >= 2) {
      exactSecrets.push(String(ord.customer).trim());
    }
    if (ord.phone) {
      const phoneRaw = String(ord.phone).trim();
      const phoneDigits = phoneRaw.replace(/\D/g, '');
      if (phoneRaw.length >= 6) exactSecrets.push(phoneRaw);
      if (phoneDigits.length >= 8) exactSecrets.push(phoneDigits);
    }
    if (ord.address && String(ord.address).trim().length >= 4) {
      exactSecrets.push(String(ord.address).trim());
    }
    if (ord.code && String(ord.code).trim().length >= 2) {
      exactSecrets.push(String(ord.code).trim());
    }
    if (ord.id && String(ord.id).trim().length >= 4) {
      exactSecrets.push(String(ord.id).trim());
    }
    exactSecrets.sort((a, b) => b.length - a.length);
    exactSecrets.forEach(secret => {
      const re = new RegExp(escapeRegExp(secret), 'gi');
      text = text.replace(re, ' ');
    });

    // 4. Dọn sạch số điện thoại còn sót, mã đơn nội bộ và nhãn liên hệ trơ trọi (hỗ trợ cả tiếng Việt có dấu)
    text = text
      .replace(/(?:\+?84|0)\d[\d\s.\-]{7,11}\d/g, ' ')
      .replace(/\b(?:DR|DC)\d{3,}\b/gi, ' ')
      .replace(new RegExp(`(^|[\\s,;()|\\/])${labelPat}\\s*[:=\\-]?(?=[\\s,;()|\\/]|$)`, 'gi'), '$1 ')
      .replace(/\(\s*\)/g, ' ')
      .replace(/\[\s*\]/g, ' ');

    // 3. Làm sạch ký tự điều khiển XML và chuẩn hóa dấu phân cách thừa
    text = text
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/\s*[|\/,;:•·\-–—]+\s*(?=[|\/,;:•·\-–—]|$)/g, ' ')
      .replace(/^\s*[|\/,;:•·\-–—]+\s*/, '')
      .replace(/\s*[|\/,;:•·\-–—]+\s*$/, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    return text;
  }

  function sanitizeGoodsInfo(order) {
    if (!order || typeof order !== 'object') return 'Hàng hóa';
    const rawProduct = stripSensitiveInfo(order.product || '', order);
    const rawGoodsType = stripSensitiveInfo(order.goodsType || '', order);

    if (rawProduct && rawGoodsType) {
      if (rawProduct.toLowerCase().includes(rawGoodsType.toLowerCase())) {
        return rawProduct;
      }
      return `${rawProduct} (${rawGoodsType})`;
    }
    if (rawProduct) return rawProduct;
    if (rawGoodsType) return rawGoodsType;
    return 'Hàng hóa';
  }

  function parseCleanNum(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    const raw = String(v || '').trim();
    if (!raw) return 0;
    const normalized = raw.replace(/\./g, '').replace(/,/g, '.').replace(/[^\d.\-]/g, '');
    const n = Number(normalized);
    return Number.isFinite(n) ? n : 0;
  }

  function prepareExportRows(eligibleEntries, opts = {}) {
    const refDateStr = String(opts.refDateStr || '').trim() || new Date().toISOString().slice(0, 10);
    const normalizePlatformFn = typeof opts.normalizePlatformFn === 'function' ? opts.normalizePlatformFn : null;
    const seenIds = new Set();
    const rows = [];
    let totalPackages = 0;
    let totalDebt = 0;

    (Array.isArray(eligibleEntries) ? eligibleEntries : []).forEach(entry => {
      const order = entry && entry.order ? entry.order : entry;
      if (!order || !order.id || seenIds.has(order.id)) return;
      seenIds.add(order.id);
      if (order.status === 'Đã hủy') return;
      if (order.warehousePaid) return;

      const debtAmount = Math.max(
        0,
        Math.round(
          entry && entry.shipCost !== undefined && entry.shipCost !== null
            ? Number(entry.shipCost)
            : parseCleanNum(order.shipCost)
        )
      );
      if (debtAmount <= 0) return;

      const packages = Math.max(1, Math.round(parseCleanNum(order.packages) || 1));
      const days = calcStorageDays(order, refDateStr);
      const goodsInfo = sanitizeGoodsInfo(order);
      const app = resolvePlatformName(order, normalizePlatformFn);

      rows.push({
        stt: rows.length + 1,
        goodsInfo,
        app,
        days,
        packages,
        debtAmount
      });
      totalPackages += packages;
      totalDebt += debtAmount;
    });

    if (rows.length === 0) {
      return { rows: [], totalOrders: 0, totalPackages: 0, totalDebt: 0 };
    }

    // Kiểm định bất biến số học trước khi tạo file Excel
    const checkPkgs = rows.reduce((s, r) => s + r.packages, 0);
    const checkDebt = rows.reduce((s, r) => s + r.debtAmount, 0);
    if (checkPkgs !== totalPackages || checkDebt !== totalDebt) {
      throw new Error('Sai lệch tổng số kiện hoặc tổng công nợ khi chuẩn bị dữ liệu Excel.');
    }

    return {
      rows,
      totalOrders: rows.length,
      totalPackages,
      totalDebt
    };
  }

  // Pure-JS UTF-8 encoder (hoạt động cả trên trình duyệt lẫn JSC không có TextEncoder)
  function encodeUtf8(str) {
    const s = String(str || '');
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(s);
    }
    const bytes = [];
    for (let i = 0; i < s.length; i++) {
      let code = s.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          code = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00);
          i++;
        }
      }
      if (code <= 0x7F) {
        bytes.push(code);
      } else if (code <= 0x7FF) {
        bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F));
      } else if (code <= 0xFFFF) {
        bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F));
      } else {
        bytes.push(
          0xF0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3F),
          0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F)
        );
      }
    }
    return new Uint8Array(bytes);
  }

  // Bảng IEEE CRC-32 chuẩn PKZIP
  const CRC32_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function writeU16(arr, off, v) {
    arr[off] = v & 0xFF;
    arr[off + 1] = (v >>> 8) & 0xFF;
  }

  function writeU32(arr, off, v) {
    arr[off] = v & 0xFF;
    arr[off + 1] = (v >>> 8) & 0xFF;
    arr[off + 2] = (v >>> 16) & 0xFF;
    arr[off + 3] = (v >>> 24) & 0xFF;
  }

  function buildZip(entries) {
    const localChunks = [];
    const centralChunks = [];
    let offset = 0;

    entries.forEach(entry => {
      const nameBytes = encodeUtf8(entry.name);
      const dataBytes = entry.data instanceof Uint8Array ? entry.data : encodeUtf8(entry.data);
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      // Local File Header (30 bytes + name)
      const localHeader = new Uint8Array(30 + nameBytes.length);
      writeU32(localHeader, 0, 0x04034B50); // signature
      writeU16(localHeader, 4, 20);         // version needed 2.0
      writeU16(localHeader, 6, 0x0800);     // UTF-8 filename flag
      writeU16(localHeader, 8, 0);          // method STORE
      writeU16(localHeader, 10, 0);         // mod time
      writeU16(localHeader, 12, 0x5521);    // mod date (neutral valid DOS date)
      writeU32(localHeader, 14, crc);
      writeU32(localHeader, 18, size);
      writeU32(localHeader, 22, size);
      writeU16(localHeader, 26, nameBytes.length);
      writeU16(localHeader, 28, 0);
      localHeader.set(nameBytes, 30);

      localChunks.push(localHeader, dataBytes);

      // Central Directory Header (46 bytes + name)
      const cdHeader = new Uint8Array(46 + nameBytes.length);
      writeU32(cdHeader, 0, 0x02014B50);
      writeU16(cdHeader, 4, 20);
      writeU16(cdHeader, 6, 20);
      writeU16(cdHeader, 8, 0x0800);
      writeU16(cdHeader, 10, 0);
      writeU16(cdHeader, 12, 0);
      writeU16(cdHeader, 14, 0x5521);
      writeU32(cdHeader, 16, crc);
      writeU32(cdHeader, 20, size);
      writeU32(cdHeader, 24, size);
      writeU16(cdHeader, 28, nameBytes.length);
      writeU16(cdHeader, 30, 0);
      writeU16(cdHeader, 32, 0);
      writeU16(cdHeader, 34, 0);
      writeU16(cdHeader, 36, 0);
      writeU32(cdHeader, 38, 0);
      writeU32(cdHeader, 42, offset);
      cdHeader.set(nameBytes, 46);

      centralChunks.push(cdHeader);
      offset += localHeader.length + size;
    });

    const cdSize = centralChunks.reduce((sum, ch) => sum + ch.length, 0);
    const eocd = new Uint8Array(22);
    writeU32(eocd, 0, 0x06054B50);
    writeU16(eocd, 4, 0);
    writeU16(eocd, 6, 0);
    writeU16(eocd, 8, entries.length);
    writeU16(eocd, 10, entries.length);
    writeU32(eocd, 12, cdSize);
    writeU32(eocd, 16, offset);
    writeU16(eocd, 20, 0);

    const totalLen = offset + cdSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    localChunks.forEach(ch => { out.set(ch, pos); pos += ch.length; });
    centralChunks.forEach(ch => { out.set(ch, pos); pos += ch.length; });
    out.set(eocd, pos);
    return out;
  }

  function xmlEscape(str) {
    return String(str ?? '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function formatDisplayWidth(str) {
    const s = String(str || '');
    let width = 0;
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      // CJK / fullwidth chars count wider in Excel/WPS
      if (code >= 0x2E80 && code <= 0x9FFF) width += 2;
      else width += 1.08;
    }
    return Math.ceil(width);
  }

  function formatMoneySample(n) {
    const abs = Math.round(Math.abs(Number(n) || 0));
    return String(abs).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function generateXlsxBytes(exportData, meta = {}) {
    if (!exportData || !Array.isArray(exportData.rows) || exportData.rows.length === 0) {
      throw new Error('Không có dữ liệu công nợ cước kho để xuất Excel.');
    }

    const rows = exportData.rows;
    const n = rows.length;
    const totalOrders = Number(exportData.totalOrders ?? n);
    const totalPackages = Number(exportData.totalPackages ?? rows.reduce((s, r) => s + r.packages, 0));
    const totalDebt = Number(exportData.totalDebt ?? rows.reduce((s, r) => s + r.debtAmount, 0));

    const exportedAtText = String(meta.exportedAtText || '').trim() || new Date().toISOString().replace('T', ' ').slice(0, 19);
    const scopeLabel = meta.scope === 'filtered'
      ? 'Danh sách công nợ đang lọc'
      : 'Toàn bộ công nợ chưa tất toán';
    const createdIso = String(meta.createdIso || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z');
    const sheetName = 'CongNoCuocKho'; // 13 ký tự, không ký tự cấm theo ECMA-376

    // Shared Strings Table (tương thích 100% Microsoft Excel & WPS Office)
    const sst = [];
    const sstMap = new Map();
    function addStr(val) {
      const s = String(val ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
      if (sstMap.has(s)) return sstMap.get(s);
      const idx = sst.length;
      sst.push(s);
      sstMap.set(s, idx);
      return idx;
    }

    function cellStr(ref, text, styleIdx) {
      const sIdx = addStr(text);
      return `<c r="${ref}" s="${styleIdx}" t="s"><v>${sIdx}</v></c>`;
    }
    function cellNum(ref, num, styleIdx) {
      const val = Number.isFinite(Number(num)) ? Number(num) : 0;
      return `<c r="${ref}" s="${styleIdx}"><v>${val}</v></c>`;
    }
    function cellFormula(ref, formula, cachedVal, styleIdx) {
      const val = Number.isFinite(Number(cachedVal)) ? Number(cachedVal) : 0;
      return `<c r="${ref}" s="${styleIdx}"><f>${xmlEscape(formula)}</f><v>${val}</v></c>`;
    }
    function cellEmpty(ref, styleIdx) {
      return `<c r="${ref}" s="${styleIdx}"/>`;
    }

    // Tự động tính độ rộng cột theo nội dung thực tế
    const colHeaders = ['STT', 'Thông tin hàng hóa', 'App', 'Số ngày', 'Số kiện', 'Số tiền nợ kho'];
    let wA = Math.max(7, formatDisplayWidth(colHeaders[0]) + 4);
    let wB = Math.max(28, formatDisplayWidth(colHeaders[1]) + 8);
    let wC = Math.max(13, formatDisplayWidth(colHeaders[2]) + 6);
    let wD = Math.max(12, formatDisplayWidth(colHeaders[3]) + 4);
    let wE = Math.max(12, formatDisplayWidth(colHeaders[4]) + 4);
    let wF = Math.max(20, formatDisplayWidth(colHeaders[5]) + 6, formatDisplayWidth(formatMoneySample(totalDebt) + ' VNĐ') + 5);

    rows.forEach(r => {
      wA = Math.max(wA, String(r.stt).length + 4);
      wB = Math.max(wB, Math.min(54, formatDisplayWidth(r.goodsInfo) + 4));
      wC = Math.max(wC, Math.min(24, formatDisplayWidth(r.app) + 5));
      wD = Math.max(wD, String(r.days).length + 5);
      wE = Math.max(wE, String(r.packages).length + 5);
      wF = Math.max(wF, formatDisplayWidth(formatMoneySample(r.debtAmount)) + 6);
    });

    // Style index mapping (khớp với xl/styles.xml bên dưới):
    // 0: default
    // 1: title (A1:F1 merged, 16pt bold navy, centered)
    // 2: subtitle (A2:F2 merged, 10pt italic slate, centered)
    // 3: table header (11pt bold white on #1E3A5F, thin border, centered, wrap)
    // 4: data center (odd row, thin border)
    // 5: data left wrap (odd row, thin border)
    // 6: data money #,##0 right (odd row, thin border)
    // 7: data center zebra (#F8FAFC, thin border)
    // 8: data left wrap zebra (#F8FAFC, thin border)
    // 9: data money #,##0 right zebra (#F8FAFC, thin border)
    // 10: table total label (bold, #E2E8F0 bg, medium top/bottom border, right aligned)
    // 11: table total integer (bold, #E2E8F0 bg, medium top/bottom border, center aligned, #,##0)
    // 12: table total money (bold, #E2E8F0 bg, medium top/bottom border, right aligned, #,##0)
    // 13: summary label amber (bold #92400E, #FEF3C7 bg, thin border, right aligned)
    // 14: summary integer amber (bold #92400E, #FEF3C7 bg, thin border, right aligned, #,##0)
    // 15: summary grand label emerald (bold 12pt #065F46, #ECFDF5 bg, medium border, right aligned)
    // 16: summary grand money emerald (bold 12pt #065F46, #ECFDF5 bg, medium border, right aligned, #,##0" VNĐ")

    const xmlRows = [];
    // Row 1: Tiêu đề báo cáo
    xmlRows.push(
      `<row r="1" ht="32" customHeight="1">` +
      cellStr('A1', 'BẢNG ĐỐI CHIẾU CÔNG NỢ CƯỚC KHO', 1) +
      cellEmpty('B1', 1) + cellEmpty('C1', 1) + cellEmpty('D1', 1) + cellEmpty('E1', 1) + cellEmpty('F1', 1) +
      `</row>`
    );

    // Row 2: Ngày giờ xuất file & phạm vi (không ghi từ khóa tìm kiếm thô để bảo mật tuyệt đối)
    xmlRows.push(
      `<row r="2" ht="20" customHeight="1">` +
      cellStr('A2', `Ngày giờ xuất: ${exportedAtText} · Phạm vi: ${scopeLabel}`, 2) +
      cellEmpty('B2', 2) + cellEmpty('C2', 2) + cellEmpty('D2', 2) + cellEmpty('E2', 2) + cellEmpty('F2', 2) +
      `</row>`
    );

    // Row 3: Khoảng đệm nhỏ
    xmlRows.push(`<row r="3" ht="8" customHeight="1"/>`);

    // Row 4: Tiêu đề cột
    xmlRows.push(
      `<row r="4" ht="26" customHeight="1">` +
      cellStr('A4', colHeaders[0], 3) +
      cellStr('B4', colHeaders[1], 3) +
      cellStr('C4', colHeaders[2], 3) +
      cellStr('D4', colHeaders[3], 3) +
      cellStr('E4', colHeaders[4], 3) +
      cellStr('F4', colHeaders[5], 3) +
      `</row>`
    );

    // Rows 5 .. (4 + n): Dữ liệu từng đơn
    const firstDataRow = 5;
    const lastDataRow = 4 + n;
    rows.forEach((r, idx) => {
      const rr = firstDataRow + idx;
      const isZebra = idx % 2 === 1;
      const sCenter = isZebra ? 7 : 4;
      const sLeft = isZebra ? 8 : 5;
      const sMoney = isZebra ? 9 : 6;
      const estLines = Math.max(1, Math.ceil(formatDisplayWidth(r.goodsInfo) / Math.max(18, wB - 3)));
      const rowHeight = Math.max(22, estLines * 16 + 6);

      xmlRows.push(
        `<row r="${rr}" ht="${rowHeight}" customHeight="1">` +
        cellNum(`A${rr}`, r.stt, sCenter) +
        cellStr(`B${rr}`, r.goodsInfo, sLeft) +
        cellStr(`C${rr}`, r.app, sCenter) +
        cellNum(`D${rr}`, r.days, sCenter) +
        cellNum(`E${rr}`, r.packages, sCenter) +
        cellNum(`F${rr}`, r.debtAmount, sMoney) +
        `</row>`
      );
    });

    // Dòng tổng cộng cuối bảng
    const tableTotalRow = lastDataRow + 1;
    xmlRows.push(
      `<row r="${tableTotalRow}" ht="25" customHeight="1">` +
      cellStr(`A${tableTotalRow}`, 'TỔNG CỘNG', 10) +
      cellEmpty(`B${tableTotalRow}`, 10) +
      cellEmpty(`C${tableTotalRow}`, 10) +
      cellEmpty(`D${tableTotalRow}`, 10) +
      cellFormula(`E${tableTotalRow}`, `SUM(E${firstDataRow}:E${lastDataRow})`, totalPackages, 11) +
      cellFormula(`F${tableTotalRow}`, `SUM(F${firstDataRow}:F${lastDataRow})`, totalDebt, 12) +
      `</row>`
    );

    // Khoảng trắng nhỏ trước khối tổng kết
    const spacerRow = tableTotalRow + 1;
    xmlRows.push(`<row r="${spacerRow}" ht="10" customHeight="1"/>`);

    // 3 dòng tổng kết nổi bật cuối báo cáo
    const sumOrdersRow = spacerRow + 1;
    const sumPkgsRow = sumOrdersRow + 1;
    const sumDebtRow = sumPkgsRow + 1;

    xmlRows.push(
      `<row r="${sumOrdersRow}" ht="23" customHeight="1">` +
      cellStr(`A${sumOrdersRow}`, 'TỔNG SỐ ĐƠN:', 13) +
      cellEmpty(`B${sumOrdersRow}`, 13) +
      cellEmpty(`C${sumOrdersRow}`, 13) +
      cellEmpty(`D${sumOrdersRow}`, 13) +
      cellEmpty(`E${sumOrdersRow}`, 13) +
      cellFormula(`F${sumOrdersRow}`, `COUNT(A${firstDataRow}:A${lastDataRow})`, totalOrders, 14) +
      `</row>`
    );

    xmlRows.push(
      `<row r="${sumPkgsRow}" ht="23" customHeight="1">` +
      cellStr(`A${sumPkgsRow}`, 'TỔNG SỐ KIỆN:', 13) +
      cellEmpty(`B${sumPkgsRow}`, 13) +
      cellEmpty(`C${sumPkgsRow}`, 13) +
      cellEmpty(`D${sumPkgsRow}`, 13) +
      cellEmpty(`E${sumPkgsRow}`, 13) +
      cellFormula(`F${sumPkgsRow}`, `SUM(E${firstDataRow}:E${lastDataRow})`, totalPackages, 14) +
      `</row>`
    );

    xmlRows.push(
      `<row r="${sumDebtRow}" ht="27" customHeight="1">` +
      cellStr(`A${sumDebtRow}`, 'TỔNG CÔNG NỢ:', 15) +
      cellEmpty(`B${sumDebtRow}`, 15) +
      cellEmpty(`C${sumDebtRow}`, 15) +
      cellEmpty(`D${sumDebtRow}`, 15) +
      cellEmpty(`E${sumDebtRow}`, 15) +
      cellFormula(`F${sumDebtRow}`, `SUM(F${firstDataRow}:F${lastDataRow})`, totalDebt, 16) +
      `</row>`
    );

    const mergeRefs = [
      'A1:F1',
      'A2:F2',
      `A${tableTotalRow}:D${tableTotalRow}`,
      `A${sumOrdersRow}:E${sumOrdersRow}`,
      `A${sumPkgsRow}:E${sumPkgsRow}`,
      `A${sumDebtRow}:E${sumDebtRow}`
    ];

    const sheetXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<dimension ref="A1:F${sumDebtRow}"/>` +
      `<sheetViews><sheetView tabSelected="1" workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="20"/>` +
      `<cols>` +
      `<col min="1" max="1" width="${wA}" customWidth="1"/>` +
      `<col min="2" max="2" width="${wB}" customWidth="1"/>` +
      `<col min="3" max="3" width="${wC}" customWidth="1"/>` +
      `<col min="4" max="4" width="${wD}" customWidth="1"/>` +
      `<col min="5" max="5" width="${wE}" customWidth="1"/>` +
      `<col min="6" max="6" width="${wF}" customWidth="1"/>` +
      `</cols>` +
      `<sheetData>${xmlRows.join('')}</sheetData>` +
      `<mergeCells count="${mergeRefs.length}">${mergeRefs.map(r => `<mergeCell ref="${r}"/>`).join('')}</mergeCells>` +
      `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>` +
      `<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>` +
      `</worksheet>`;

    const sharedStringsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sst.length}" uniqueCount="${sst.length}">` +
      sst.map(t => `<si><t xml:space="preserve">${xmlEscape(t)}</t></si>`).join('') +
      `</sst>`;

    const stylesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<numFmts count="2">` +
      `<numFmt numFmtId="164" formatCode="#,##0"/>` +
      `<numFmt numFmtId="165" formatCode="#,##0&quot; VNĐ&quot;"/>` +
      `</numFmts>` +
      `<fonts count="7">` +
      `<font><sz val="11"/><color rgb="FF0F172A"/><name val="Arial"/></font>` +                         // 0 default
      `<font><b/><sz val="16"/><color rgb="FF1E3A5F"/><name val="Arial"/></font>` +                     // 1 title
      `<font><i/><sz val="10"/><color rgb="FF475569"/><name val="Arial"/></font>` +                     // 2 subtitle
      `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>` +                     // 3 header
      `<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Arial"/></font>` +                     // 4 total bold
      `<font><b/><sz val="11"/><color rgb="FF92400E"/><name val="Arial"/></font>` +                     // 5 amber bold
      `<font><b/><sz val="12"/><color rgb="FF065F46"/><name val="Arial"/></font>` +                     // 6 emerald bold
      `</fonts>` +
      `<fills count="6">` +
      `<fill><patternFill patternType="none"/></fill>` +                                                 // 0 mandatory
      `<fill><patternFill patternType="gray125"/></fill>` +                                              // 1 mandatory
      `<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A5F"/><bgColor indexed="64"/></patternFill></fill>` + // 2 navy header
      `<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>` + // 3 zebra row
      `<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>` + // 4 total row
      `<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>` + // 5 amber summary (note: #ECFDF5 handled via cell? add fill 6)
      `</fills>` +
      `<borders count="4">` +
      `<border><left/><right/><top/><bottom/><diagonal/></border>` +                                     // 0 none
      `<border>` +                                                                                       // 1 thin grid
        `<left style="thin"><color rgb="FFCBD5E1"/></left>` +
        `<right style="thin"><color rgb="FFCBD5E1"/></right>` +
        `<top style="thin"><color rgb="FFCBD5E1"/></top>` +
        `<bottom style="thin"><color rgb="FFCBD5E1"/></bottom>` +
        `<diagonal/>` +
      `</border>` +
      `<border>` +                                                                                       // 2 table total medium
        `<left style="thin"><color rgb="FF94A3B8"/></left>` +
        `<right style="thin"><color rgb="FF94A3B8"/></right>` +
        `<top style="medium"><color rgb="FF1E3A5F"/></top>` +
        `<bottom style="medium"><color rgb="FF1E3A5F"/></bottom>` +
        `<diagonal/>` +
      `</border>` +
      `<border>` +                                                                                       // 3 grand summary emerald
        `<left style="medium"><color rgb="FF059669"/></left>` +
        `<right style="medium"><color rgb="FF059669"/></right>` +
        `<top style="medium"><color rgb="FF059669"/></top>` +
        `<bottom style="medium"><color rgb="FF059669"/></bottom>` +
        `<diagonal/>` +
      `</border>` +
      `</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="17">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +                                                                                         // 0 default
      `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` +  // 1 title
      `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` +  // 2 subtitle
      `<xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` + // 3 header
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` + // 4 data center
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>` + // 5 data left wrap
      `<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 6 data money
      `<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` + // 7 zebra center
      `<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center" wrapText="1"/></xf>` + // 8 zebra left wrap
      `<xf numFmtId="164" fontId="0" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 9 zebra money
      `<xf numFmtId="0" fontId="4" fillId="4" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 10 table total label
      `<xf numFmtId="164" fontId="4" fillId="4" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>` + // 11 table total qty
      `<xf numFmtId="164" fontId="4" fillId="4" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 12 table total money
      `<xf numFmtId="0" fontId="5" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 13 summary label amber
      `<xf numFmtId="164" fontId="5" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 14 summary int amber
      `<xf numFmtId="0" fontId="6" fillId="6" borderId="3" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 15 summary grand label emerald
      `<xf numFmtId="165" fontId="6" fillId="6" borderId="3" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>` + // 16 summary grand money emerald
      `</cellXfs>` +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
      `<dxfs count="0"/>` +
      `<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>` +
      `</styleSheet>`;

    // Đảm bảo fillId="6" (#ECFDF5) tồn tại khớp với count="7"
    const finalStylesXml = stylesXml
      .replace('<fills count="6">', '<fills count="7">')
      .replace(
        '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill></fills>',
        '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFECFDF5"/><bgColor indexed="64"/></patternFill></fill></fills>'
      );

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets>` +
      `</workbook>`;

    const workbookRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
      `</Relationships>`;

    const rootRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
      `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
      `</Relationships>`;

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
      `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
      `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
      `</Types>`;

    const coreXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
      `<dc:title>Bảng Đối Chiếu Công Nợ Cước Kho</dc:title>` +
      `<dc:creator>DAIRYCOW LOGISTICS</dc:creator>` +
      `<cp:lastModifiedBy>DAIRYCOW LOGISTICS</cp:lastModifiedBy>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${xmlEscape(createdIso)}</dcterms:created>` +
      `<dcterms:modified xsi:type="dcterms:W3CDTF">${xmlEscape(createdIso)}</dcterms:modified>` +
      `</cp:coreProperties>`;

    const appXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
      `<Application>DAIRYCOW LOGISTICS</Application>` +
      `</Properties>`;

    return buildZip([
      { name: '[Content_Types].xml', data: contentTypesXml },
      { name: '_rels/.rels', data: rootRelsXml },
      { name: 'docProps/core.xml', data: coreXml },
      { name: 'docProps/app.xml', data: appXml },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRelsXml },
      { name: 'xl/styles.xml', data: finalStylesXml },
      { name: 'xl/sharedStrings.xml', data: sharedStringsXml },
      { name: 'xl/worksheets/sheet1.xml', data: sheetXml }
    ]);
  }

  function triggerDownload(uint8Array, filename) {
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const blob = new Blob([uint8Array], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || buildFilename();
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  root.WarehouseExcel = {
    buildFilename,
    calcStorageDays,
    resolvePlatformName,
    stripSensitiveInfo,
    sanitizeGoodsInfo,
    prepareExportRows,
    generateXlsxBytes,
    triggerDownload
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
