// ============================================================================
// MODULE ĐỘC LẬP: QUẢN LÝ TÀI CHÍNH CÁ NHÂN & VỐN CHỦ SỞ HỮU (OWNER FINANCE)
// Nguyên tắc hạch toán tuyệt đối:
// - Độc lập 100% với doanh thu, chi phí, lợi nhuận, số đơn và công nợ Logistics.
// - Không ghi nhận trùng giao dịch (đơn hàng cá nhân liên kết 1-1 bằng id otx_po_<id>).
// - Tận dụng cơ chế lưu trữ, sao lưu 10 mốc và đồng bộ 2 chiều Firebase hiện có.
// ============================================================================
(function (global) {
  'use strict';

  const OWNER_TX_TYPES = [
    { val: 'capital_in', label: 'Bổ sung vốn', icon: '📥', badgeClass: 'of-badge-in', desc: 'Tiền cá nhân chuyển vào tài khoản kinh doanh' },
    { val: 'owner_withdraw', label: 'Rút tiền chủ sở hữu', icon: '📤', badgeClass: 'of-badge-out', desc: 'Tiền chuyển từ tài khoản kinh doanh sang tài khoản cá nhân' },
    { val: 'personal_expense', label: 'Chi tiêu cá nhân', icon: '🛒', badgeClass: 'of-badge-exp', desc: 'Mua sắm, ăn uống hoặc nhu cầu riêng của chủ sở hữu' },
    { val: 'personal_order', label: 'Đơn hàng cá nhân', icon: '📦', badgeClass: 'of-badge-ord', desc: 'Thanh toán hàng hóa mua cho bản thân (không tính vào Logistics)' },
    { val: 'internal_transfer', label: 'Chuyển tiền nội bộ', icon: '🔄', badgeClass: 'of-badge-trf', desc: 'Điều chuyển tiền giữa các tài khoản cùng chủ sở hữu' }
  ];

  const PERSONAL_ORDER_PAY_STATUSES = ['Chưa thanh toán', 'Thanh toán một phần', 'Đã thanh toán'];

  let ownerTab = 'overview'; // 'overview' | 'record' | 'orders' | 'history'
  let ownerPeriodMode = 'bizperiod'; // 'bizperiod' | 'day' | 'month' | 'custom' | 'all'
  let ownerDate = '';
  let ownerMonth = '';
  let ownerFromDate = '';
  let ownerToDate = '';
  let ownerTxFilter = ''; // '' | capital_in | owner_withdraw | personal_expense | personal_order | internal_transfer
  let ownerAccountFilter = '';
  let ownerOrderStatusFilter = '';
  let ownerSearch = '';
  let pendingReceiptDataUrl = '';

  function ensureDateDefaults() {
    const today = typeof dateKey === 'function' ? dateKey() : new Date().toISOString().slice(0, 10);
    if (!ownerDate) ownerDate = today;
    if (!ownerMonth) ownerMonth = today.slice(0, 7);
    if (!ownerFromDate) ownerFromDate = today.slice(0, 8) + '01';
    if (!ownerToDate) ownerToDate = today;
  }

  function defaultOwnerAccounts() {
    const stamp = typeof nowStamp === 'function' ? nowStamp() : '';
    return [
      {
        id: 'acc_biz',
        name: 'Tài khoản Kinh doanh',
        group: 'business',
        openingBalance: 0,
        note: 'Tài khoản vận hành hoạt động Logistics',
        updatedAt: stamp,
        updatedAtMs: 0
      },
      {
        id: 'acc_personal',
        name: 'Tài khoản Cá nhân (Chính)',
        group: 'personal',
        openingBalance: 0,
        note: 'Tài khoản chi tiêu & tích lũy cá nhân của chủ sở hữu',
        updatedAt: stamp,
        updatedAtMs: 0
      },
      {
        id: 'acc_personal_sub',
        name: 'Tài khoản Phụ / Dự phòng',
        group: 'personal',
        openingBalance: 0,
        note: 'Tài khoản phụ cá nhân (có thể sửa số dư ban đầu theo thực tế)',
        updatedAt: stamp,
        updatedAtMs: 0
      }
    ];
  }

  function resolveOwnerAccounts(rawList, delMap, initialized = false) {
    if (Array.isArray(rawList)) {
      const filtered = typeof filterOutDeleted === 'function' ? filterOutDeleted(rawList, delMap) : rawList.filter(Boolean);
      if (filtered.length > 0 || initialized) return filtered;
    }
    if (initialized) return [];
    const defs = defaultOwnerAccounts();
    return typeof filterOutDeleted === 'function' ? filterOutDeleted(defs, delMap) : defs;
  }

  function ensureOwnerCollections(targetDb = db) {
    if (!targetDb || typeof targetDb !== 'object') return;
    if (!Array.isArray(targetDb.ownerAccounts)) {
      targetDb.ownerAccounts = resolveOwnerAccounts(targetDb.ownerAccounts, targetDb.deletedIds, Boolean(targetDb._ownerAccountsInitialized));
    }
    if (!Array.isArray(targetDb.ownerTransactions)) targetDb.ownerTransactions = [];
    if (!Array.isArray(targetDb.personalOrders)) targetDb.personalOrders = [];
    targetDb._ownerAccountsInitialized = true;
  }

  function getTxTypeMeta(type) {
    return OWNER_TX_TYPES.find(t => t.val === type) || OWNER_TX_TYPES[2];
  }

  function getAccountById(id, accountsList) {
    const list = Array.isArray(accountsList) ? accountsList : (db.ownerAccounts || []);
    return list.find(a => a && a.id === id) || null;
  }

  function getAccountName(id, accountsList) {
    if (!id) return '—';
    const acc = getAccountById(id, accountsList);
    return acc ? acc.name : id;
  }

  function getDefaultAccountId(group = 'personal') {
    ensureOwnerCollections(db);
    const list = db.ownerAccounts || [];
    const match = list.find(a => a.group === group);
    return match ? match.id : (list[0]?.id || '');
  }

  // Công thức chuẩn mục 2C: TỔNG CHI PHÍ CÁ NHÂN = Tiền hàng + Phí vận chuyển + Phí kho + Phí đóng gói + Chi phí khác
  function calcPersonalOrderTotals(po) {
    const cny = parseNum(po?.goodsCny);
    const rate = parseNum(po?.rate);
    const vndIn = parseNum(po?.goodsVnd);
    const goodsVnd = (cny > 0 && rate > 0) ? Math.round(cny * rate) : Math.round(vndIn);
    const shipCnVn = Math.max(0, Math.round(parseNum(po?.shipCnVn)));
    const warehouseFee = Math.max(0, Math.round(parseNum(po?.warehouseFee)));
    const packFee = Math.max(0, Math.round(parseNum(po?.packFee)));
    const otherFee = Math.max(0, Math.round(parseNum(po?.otherFee)));
    const totalCost = goodsVnd + shipCnVn + warehouseFee + packFee + otherFee;
    const status = po?.paymentStatus || 'Chưa thanh toán';
    const rawPaid = Math.max(0, Math.round(parseNum(po?.paidAmount)));
    const paidAmount = status === 'Đã thanh toán' ? totalCost : status === 'Chưa thanh toán' ? 0 : Math.min(totalCost, rawPaid);
    const unpaidAmount = Math.max(0, totalCost - paidAmount);
    return { goodsVnd, shipCnVn, warehouseFee, packFee, otherFee, totalCost, paidAmount, unpaidAmount };
  }

  function matchesOwnerPeriod(dStr, modeOverride = null) {
    ensureDateDefaults();
    const mode = modeOverride || ownerPeriodMode;
    if (mode === 'all') return true;
    const clean = typeof normalizeDateStr === 'function' ? normalizeDateStr(dStr) : String(dStr || '').slice(0, 10);
    if (!clean) return false;
    if (mode === 'bizperiod') {
      if (typeof getSelectedBusinessPeriod === 'function' && typeof isDateInPeriod === 'function') {
        return isDateInPeriod(clean, getSelectedBusinessPeriod());
      }
      return clean.startsWith(ownerMonth);
    }
    if (mode === 'day') return clean === ownerDate;
    if (mode === 'month') return clean.startsWith(ownerMonth);
    if (mode === 'custom') {
      const from = ownerFromDate || '0000-01-01';
      const to = ownerToDate || '9999-12-31';
      return clean >= from && clean <= to;
    }
    return true;
  }

  function getOwnerPeriodLabel(modeOverride = null) {
    ensureDateDefaults();
    const mode = modeOverride || ownerPeriodMode;
    if (mode === 'bizperiod' && typeof getSelectedBusinessPeriod === 'function') {
      return getSelectedBusinessPeriod().label;
    }
    if (mode === 'day') return `Ngày ${dateText(ownerDate)}`;
    if (mode === 'month') {
      const [y, m] = (ownerMonth || dateKey().slice(0, 7)).split('-');
      return `Tháng ${m}/${y}`;
    }
    if (mode === 'custom') return `Từ ${dateText(ownerFromDate)} đến ${dateText(ownerToDate)}`;
    return 'Toàn bộ lịch sử';
  }

  function isSelectedBizPeriodLocked() {
    return typeof isSelectedPeriodClosed === 'function' && isSelectedPeriodClosed();
  }

  // Tính số dư thực tế từng tài khoản từ toàn bộ lịch sử giao dịch (chống trùng tuyệt đối)
  function calcOwnerAccountBalances(targetDb = db) {
    ensureOwnerCollections(targetDb);
    const accounts = (targetDb.ownerAccounts || []).map(a => ({
      ...a,
      opening: Math.round(parseNum(a.openingBalance)),
      inflow: 0,
      outflow: 0,
      balance: Math.round(parseNum(a.openingBalance))
    }));
    const byId = new Map(accounts.map(a => [a.id, a]));
    const del = targetDb.deletedIds || {};

    (targetDb.ownerTransactions || []).forEach(tx => {
      if (!tx || !tx.id || del[tx.id]) return;
      const amt = Math.max(0, Math.round(parseNum(tx.amount)));
      if (amt <= 0) return;

      if (tx.fromAccountId && byId.has(tx.fromAccountId)) {
        const fromAcc = byId.get(tx.fromAccountId);
        fromAcc.outflow += amt;
        fromAcc.balance -= amt;
      }
      if (tx.toAccountId && byId.has(tx.toAccountId) && tx.toAccountId !== tx.fromAccountId) {
        const toAcc = byId.get(tx.toAccountId);
        toAcc.inflow += amt;
        toAcc.balance += amt;
      }
    });

    const businessBalance = accounts.filter(a => a.group === 'business').reduce((s, a) => s + a.balance, 0);
    const personalBalance = accounts.filter(a => a.group !== 'business').reduce((s, a) => s + a.balance, 0);
    const totalOwnerHolding = businessBalance + personalBalance;

    return { accounts, byId, businessBalance, personalBalance, totalOwnerHolding };
  }

  // Tổng hợp đầy đủ 7 chỉ tiêu Dashboard Tài chính & 6 chỉ tiêu Tổng quan theo kỳ lọc
  function calcOwnerFinanceSummary(modeOverride = null, targetDb = db) {
    ensureOwnerCollections(targetDb);
    const balances = calcOwnerAccountBalances(targetDb);
    const del = targetDb.deletedIds || {};

    const txsInPeriod = (targetDb.ownerTransactions || []).filter(tx => tx && tx.id && !del[tx.id] && matchesOwnerPeriod(tx.date, modeOverride));
    const ordersInPeriod = (targetDb.personalOrders || []).filter(po => po && po.id && !del[po.id] && matchesOwnerPeriod(po.date, modeOverride));

    let totalCapitalIn = 0;
    let totalWithdrawn = 0;
    let totalPersonalExpense = 0;
    let totalInternalTransfer = 0;
    let totalPersonalOrdersPaidTx = 0;
    let personalOrderPaidViaBiz = 0;
    let standalonePersonalOrderTx = 0;

    txsInPeriod.forEach(tx => {
      const amt = Math.max(0, Math.round(parseNum(tx.amount)));
      if (tx.type === 'capital_in') totalCapitalIn += amt;
      else if (tx.type === 'owner_withdraw') totalWithdrawn += amt;
      else if (tx.type === 'personal_expense') totalPersonalExpense += amt;
      else if (tx.type === 'internal_transfer') totalInternalTransfer += amt;
      else if (tx.type === 'personal_order') {
        totalPersonalOrdersPaidTx += amt;
        if (!tx.personalOrderId) standalonePersonalOrderTx += amt;
        const fromAcc = getAccountById(tx.fromAccountId, targetDb.ownerAccounts);
        if (fromAcc && fromAcc.group === 'business') personalOrderPaidViaBiz += amt;
      }
    });

    // Giá trị đơn hàng cá nhân = tổng đơn trong mục Quản lý đơn hàng cá nhân + giao dịch đơn cá nhân ghi lẻ (không trùng nhau)
    const linkedOrdersValue = ordersInPeriod.reduce((s, po) => s + calcPersonalOrderTotals(po).totalCost, 0);
    const linkedOrdersUnpaid = ordersInPeriod.reduce((s, po) => s + calcPersonalOrderTotals(po).unpaidAmount, 0);
    const totalPersonalOrdersValue = linkedOrdersValue + standalonePersonalOrderTx;

    return {
      ...balances,
      txCount: txsInPeriod.length,
      personalOrderCount: ordersInPeriod.length,
      totalCapitalIn,
      totalWithdrawn,
      totalPersonalExpense,
      totalInternalTransfer,
      totalPersonalOrdersValue,
      totalPersonalOrdersPaidTx,
      linkedOrdersUnpaid,
      personalOrderPaidViaBiz
    };
  }

  // Đồng bộ 1-1 giao dịch thanh toán cho Đơn hàng cá nhân (đảm bảo KHÔNG BAO GIỜ ghi nhận trùng)
  function syncLinkedTransactionForPersonalOrder(po, stamp, stampFull, nowMs) {
    ensureOwnerCollections(db);
    const linkedTxId = `otx_po_${po.id}`;
    const totals = calcPersonalOrderTotals(po);
    const existingIdx = db.ownerTransactions.findIndex(t => t.id === linkedTxId || (t.personalOrderId && t.personalOrderId === po.id));

    if (totals.paidAmount <= 0) {
      if (existingIdx !== -1) {
        const oldId = db.ownerTransactions[existingIdx].id;
        markDeletedId(oldId);
        db.ownerTransactions.splice(existingIdx, 1);
      }
      return null;
    }

    const payAccId = po.payAccountId || getDefaultAccountId('personal');
    const payAcc = getAccountById(payAccId);
    const bizTag = payAcc && payAcc.group === 'business'
      ? ' [Chi cá nhân qua TK Kinh doanh · Không tính chi phí Logistics]'
      : '';

    const prevTx = existingIdx !== -1 ? db.ownerTransactions[existingIdx] : null;
    const tx = {
      id: prevTx ? prevTx.id : linkedTxId,
      date: po.date || dateKey(),
      type: 'personal_order',
      amount: totals.paidAmount,
      fromAccountId: payAccId,
      toAccountId: '',
      title: `Đơn cá nhân: ${po.product || 'Mua hàng riêng'}${po.platform ? ` (${normalizePlatformName(po.platform)})` : ''}`,
      note: `${po.note ? po.note + ' ' : ''}(Hàng ${money(totals.goodsVnd)}đ + VC ${money(totals.shipCnVn)}đ + Kho ${money(totals.warehouseFee)}đ + ĐG ${money(totals.packFee)}đ + Khác ${money(totals.otherFee)}đ)${bizTag}`.trim(),
      receiptImage: prevTx?.receiptImage || '',
      personalOrderId: po.id,
      updatedAt: stamp,
      updatedAtMs: nowMs,
      history: Array.isArray(prevTx?.history) ? [...prevTx.history] : []
    };
    tx.history.unshift({
      time: stampFull,
      action: prevTx ? 'Đồng bộ cập nhật từ Đơn cá nhân' : 'Tự động ghi nhận từ Đơn cá nhân',
      detail: `Thanh toán ${money(tx.amount)} ₫ từ ${getAccountName(payAccId)}`
    });

    if (db.deletedIds && db.deletedIds[tx.id]) delete db.deletedIds[tx.id];
    if (existingIdx !== -1) db.ownerTransactions[existingIdx] = tx;
    else db.ownerTransactions.unshift(tx);
    return tx;
  }

  function renderPeriodBar() {
    ensureDateDefaults();
    return `<div class="period-bar">
      <button type="button" class="chip ${ownerPeriodMode === 'bizperiod' ? 'active' : ''}" onclick="OwnerFinance.setPeriodMode('bizperiod')">📅 Kỳ kế toán</button>
      <button type="button" class="chip ${ownerPeriodMode === 'day' ? 'active' : ''}" onclick="OwnerFinance.setPeriodMode('day')">Ngày</button>
      <button type="button" class="chip ${ownerPeriodMode === 'month' ? 'active' : ''}" onclick="OwnerFinance.setPeriodMode('month')">Tháng</button>
      <button type="button" class="chip ${ownerPeriodMode === 'custom' ? 'active' : ''}" onclick="OwnerFinance.setPeriodMode('custom')">Tùy chọn</button>
      <button type="button" class="chip ${ownerPeriodMode === 'all' ? 'active' : ''}" onclick="OwnerFinance.setPeriodMode('all')">Toàn bộ lịch sử</button>
      ${ownerPeriodMode === 'day' ? `<input type="date" class="field" style="padding:5px 9px" value="${esc(ownerDate)}" onchange="OwnerFinance.setDateVal('day',this.value)">` : ''}
      ${ownerPeriodMode === 'month' ? `<input type="month" class="field" style="padding:5px 9px" value="${esc(ownerMonth)}" onchange="OwnerFinance.setDateVal('month',this.value)">` : ''}
      ${ownerPeriodMode === 'custom' ? `
        <input type="date" class="field" style="padding:5px 9px" value="${esc(ownerFromDate)}" onchange="OwnerFinance.setDateVal('from',this.value)">
        <span style="font-size:12px;color:var(--muted)">→</span>
        <input type="date" class="field" style="padding:5px 9px" value="${esc(ownerToDate)}" onchange="OwnerFinance.setDateVal('to',this.value)">
      ` : ''}
    </div>`;
  }

  function renderOverviewTab(topToolbar, summary) {
    const periodLabel = getOwnerPeriodLabel();
    const isAdmin = currentUserRole === 'admin';
    const allTimeSummary = calcOwnerFinanceSummary('all');

    const dashboardRows = [
      { label: 'Tiền trong tài khoản kinh doanh', meaning: 'Số dư thực tế hiện có trên các tài khoản kinh doanh', val: summary.businessBalance, cls: summary.businessBalance >= 0 ? 'blue-color' : 'expense-color', isBalance: true },
      { label: 'Tiền trong tài khoản cá nhân', meaning: 'Số dư thực tế hiện có trên các tài khoản cá nhân & tài khoản phụ', val: summary.personalBalance, cls: summary.personalBalance >= 0 ? 'income-color' : 'expense-color', isBalance: true },
      { label: 'Tổng tiền chủ sở hữu đang nắm giữ', meaning: 'Tổng số dư tất cả tài khoản được theo dõi (Kinh doanh + Cá nhân)', val: summary.totalOwnerHolding, cls: 'of-total-highlight', isBalance: true },
      { label: 'Tổng tiền bổ sung', meaning: 'Tiền cá nhân chuyển vào tài khoản kinh doanh (không tính doanh thu)', val: summary.totalCapitalIn, allVal: allTimeSummary.totalCapitalIn, cls: 'blue-color' },
      { label: 'Tổng tiền rút ra', meaning: 'Tiền chuyển từ tài khoản kinh doanh sang tài khoản cá nhân', val: summary.totalWithdrawn, allVal: allTimeSummary.totalWithdrawn, cls: 'amber-color' },
      { label: 'Tổng chi tiêu cá nhân', meaning: 'Tiền đã sử dụng cho nhu cầu riêng (ăn uống, mua sắm cá nhân)', val: summary.totalPersonalExpense, allVal: allTimeSummary.totalPersonalExpense, cls: 'expense-color' },
      { label: 'Giá trị đơn hàng cá nhân', meaning: 'Tổng chi phí mua hàng riêng (không tính vào chi phí hay lãi Logistics)', val: summary.totalPersonalOrdersValue, allVal: allTimeSummary.totalPersonalOrdersValue, cls: 'expense-color' }
    ];

    return `<div class="section-stack">
      ${topToolbar}

      <div class="of-isolation-banner">
        <div>
          <strong>🛡️ Hạch toán tách biệt tuyệt đối (Owner Finance ↔ Logistics)</strong>
          <div class="subline">Mọi khoản bổ sung vốn, rút tiền, chi tiêu riêng, đơn cá nhân và chuyển khoản nội bộ chỉ tính trong phân hệ này — <b>không làm thay đổi doanh thu, chi phí, lợi nhuận, công nợ khách hàng hay kỳ chốt ngày 26 của Logistics</b>.</div>
        </div>
        <div class="row-actions">
          <button type="button" class="btn small" onclick="OwnerFinance.openNewAccount()">🏦 Thêm / Sửa tài khoản</button>
          <button type="button" class="btn small primary" onclick="OwnerFinance.openNewTx('capital_in')">＋ Ghi giao dịch cá nhân</button>
        </div>
      </div>

      <div class="of-kpi-grid">
        <div class="cash-card profit-highlight" style="cursor:pointer" onclick="OwnerFinance.setTab('history')">
          <span class="cash-label">💰 1. Tổng tiền cá nhân đang nắm giữ</span>
          <strong class="cash-val ${summary.personalBalance >= 0 ? 'income-color' : 'expense-color'}">${money(summary.personalBalance)} ₫</strong>
          <span class="cash-sub">Tổng toàn bộ TK (KD + Cá nhân): <b>${money(summary.totalOwnerHolding)} ₫</b></span>
        </div>
        <div class="cash-card" style="cursor:pointer" onclick="OwnerFinance.jumpHistoryFilter('capital_in')">
          <span class="cash-label">📥 2. Đã bổ sung vào TK kinh doanh</span>
          <strong class="cash-val blue-color">+${money(summary.totalCapitalIn)} ₫</strong>
          <span class="cash-sub">Kỳ xem: ${esc(periodLabel)} · Điều chuyển vốn chủ sở hữu</span>
        </div>
        <div class="cash-card" style="cursor:pointer" onclick="OwnerFinance.jumpHistoryFilter('owner_withdraw')">
          <span class="cash-label">📤 3. Đã rút khỏi hoạt động kinh doanh</span>
          <strong class="cash-val amber-color">${money(summary.totalWithdrawn)} ₫</strong>
          <span class="cash-sub">Chuyển từ TK kinh doanh về TK cá nhân</span>
        </div>
        <div class="cash-card" style="cursor:pointer" onclick="OwnerFinance.jumpHistoryFilter('personal_expense')">
          <span class="cash-label">🛒 4. Tổng chi tiêu cá nhân</span>
          <strong class="cash-val expense-color">−${money(summary.totalPersonalExpense)} ₫</strong>
          <span class="cash-sub">Chi tiêu sinh hoạt, mua sắm riêng của chủ sở hữu</span>
        </div>
        <div class="cash-card" style="cursor:pointer" onclick="OwnerFinance.setTab('orders')">
          <span class="cash-label">📦 5. Tổng giá trị đơn hàng cá nhân</span>
          <strong class="cash-val expense-color">${money(summary.totalPersonalOrdersValue)} ₫</strong>
          <span class="cash-sub">${summary.personalOrderCount} đơn trong kỳ${summary.personalOrderPaidViaBiz > 0 ? ` · Chi qua TK KD: ${money(summary.personalOrderPaidViaBiz)} ₫` : ''}</span>
        </div>
        <div class="cash-card" style="cursor:pointer" onclick="OwnerFinance.jumpHistoryFilter('internal_transfer')">
          <span class="cash-label">🔄 6. Tổng chuyển tiền giữa các tài khoản</span>
          <strong class="cash-val">${money(summary.totalInternalTransfer)} ₫</strong>
          <span class="cash-sub">Chuyển nội bộ cùng chủ sở hữu (không phải doanh thu/chi phí)</span>
        </div>
      </div>

      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">📋 Dashboard Tài chính Chủ sở hữu (${esc(periodLabel)})</div>
            <div class="panel-sub">Bảng tổng hợp đối soát số dư thực tế các tài khoản và luồng tiền cá nhân theo tháng hoặc toàn bộ lịch sử</div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn small ${ownerPeriodMode === 'month' ? 'primary' : ''}" onclick="OwnerFinance.setPeriodMode('month')">Theo tháng</button>
            <button type="button" class="btn small ${ownerPeriodMode === 'all' ? 'primary' : ''}" onclick="OwnerFinance.setPeriodMode('all')">Toàn bộ lịch sử</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Chỉ tiêu</th>
                <th>Ý nghĩa</th>
                <th>Giá trị (${esc(periodLabel)})</th>
                <th>Lũy kế toàn bộ lịch sử</th>
              </tr>
            </thead>
            <tbody>
              ${dashboardRows.map(r => `<tr>
                <td data-label="Chỉ tiêu"><b>${esc(r.label)}</b></td>
                <td data-label="Ý nghĩa"><span class="subline">${esc(r.meaning)}</span></td>
                <td data-label="Kỳ xem"><b class="${r.cls}" style="font-size:14.5px">${money(r.val)} ₫</b></td>
                <td data-label="Toàn lịch sử">${r.isBalance ? `<span class="subline">Số dư thời điểm hiện tại</span>` : `<b>${money(r.allVal)} ₫</b>`}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">🏦 Danh sách Tài khoản đang theo dõi (${summary.accounts.length} tài khoản)</div>
            <div class="panel-sub">Bấm "Sửa số dư đầu" để nhập số dư thực tế ban đầu của từng tài khoản (VD: Tài khoản phụ 29.669.088 ₫)</div>
          </div>
          ${isAdmin ? `<button type="button" class="btn small primary" onclick="OwnerFinance.openNewAccount()">＋ Thêm tài khoản</button>` : ''}
        </div>
        <div class="of-accounts-grid">
          ${summary.accounts.map(acc => `
            <div class="of-acc-card ${acc.group === 'business' ? 'is-biz' : 'is-personal'}">
              <div class="of-acc-top">
                <span class="of-acc-tag ${acc.group === 'business' ? 'tag-biz' : 'tag-per'}">${acc.group === 'business' ? '🏢 Tài khoản Kinh doanh' : '👤 Tài khoản Cá nhân'}</span>
                ${isAdmin ? `<button type="button" class="iconbtn" onclick="OwnerFinance.editAccount('${acc.id}')">Sửa số dư đầu</button>` : ''}
              </div>
              <div class="of-acc-name">${esc(acc.name)}</div>
              <div class="of-acc-bal ${acc.balance >= 0 ? '' : 'expense-color'}">${money(acc.balance)} ₫</div>
              <div class="of-acc-meta">
                Đầu kỳ: <b>${money(acc.opening)} ₫</b> · Vào: <b class="income-color">+${money(acc.inflow)} ₫</b> · Ra: <b class="expense-color">−${money(acc.outflow)} ₫</b>
              </div>
              ${acc.note ? `<div class="subline" style="margin-top:4px">${esc(acc.note)}</div>` : ''}
            </div>
          `).join('')}
        </div>
      </section>
    </div>`;
  }

  function renderRecordTab(topToolbar, summary) {
    return `<div class="section-stack">
      ${topToolbar}
      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">💸 Chọn nhanh loại Giao dịch Tài chính Cá nhân cần ghi nhận</div>
            <div class="panel-sub">Chọn đúng loại giao dịch bên dưới để hệ thống tự định khoản số dư tài khoản nguồn/đích chính xác, không làm sai lệch báo cáo Logistics</div>
          </div>
        </div>
        <div class="of-action-cards">
          ${OWNER_TX_TYPES.map((t, idx) => `
            <div class="of-action-card" onclick="${t.val === 'personal_order' ? "OwnerFinance.openNewPersonalOrder()" : `OwnerFinance.openNewTx('${t.val}')`}">
              <div class="of-action-head">
                <span class="of-action-ico">${t.icon}</span>
                <span class="of-badge ${t.badgeClass}">${idx + 1}. ${esc(t.label)}</span>
              </div>
              <p class="of-action-desc">${esc(t.desc)}</p>
              <div class="of-action-cta">
                <span class="link-btn" style="padding:0">${t.val === 'personal_order' ? '＋ Tạo Đơn hàng cá nhân →' : `＋ Ghi ${esc(t.label)} →`}</span>
              </div>
            </div>
          `).join('')}
        </div>
      </section>

      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">⚖️ Nguyên tắc hạch toán tự động &amp; Đối soát số dư nhanh</div>
            <div class="panel-sub">Số dư hiện tại: TK Kinh doanh <b class="blue-color">${money(summary.businessBalance)} ₫</b> · TK Cá nhân <b class="income-color">${money(summary.personalBalance)} ₫</b> · Tổng nắm giữ <b>${money(summary.totalOwnerHolding)} ₫</b></div>
          </div>
          <button type="button" class="btn small" onclick="OwnerFinance.openNewTx('personal_order')">📝 Ghi nhanh chi đơn cá nhân (không tạo phiếu đơn)</button>
        </div>
        <div style="padding:14px 18px;font-size:13px;color:var(--ink-secondary);line-height:1.65">
          <div>• <b>Bổ sung vốn / Rút tiền / Chuyển tiền nội bộ:</b> Trừ đúng số tiền ở Tài khoản nguồn, cộng đúng số tiền vào Tài khoản đích → <b>không tạo doanh thu ảo, không tạo chi phí ảo</b>.</div>
          <div>• <b>Thanh toán Đơn hàng cá nhân bằng Tài khoản Kinh doanh:</b> Trừ số dư Tài khoản Kinh doanh và ghi nhận là <b>Chi cá nhân của chủ sở hữu</b> → <b>Lợi nhuận &amp; Chi phí vận hành Logistics giữ nguyên 100%</b>.</div>
          <div>• <b>Chống ghi trùng giao dịch:</b> Khi bạn đánh dấu <i>Đã thanh toán</i> ở mục <b>Đơn hàng cá nhân</b>, hệ thống tự động tạo duy nhất 1 bút toán liên kết trong Lịch sử giao dịch và tự cập nhật mỗi khi bạn sửa đơn.</div>
        </div>
      </section>
    </div>`;
  }

  function getPersonalOrdersTableData() {
    ensureOwnerCollections(db);
    const q = ownerSearch.toLowerCase();
    const all = db.personalOrders || [];
    const filtered = all.filter(po => {
      if (!matchesOwnerPeriod(po.date)) return false;
      if (ownerOrderStatusFilter && (po.paymentStatus || 'Chưa thanh toán') !== ownerOrderStatusFilter) return false;
      const text = `${po.product || ''} ${po.platform || ''} ${po.paymentStatus || ''} ${po.note || ''} ${getAccountName(po.payAccountId)}`.toLowerCase();
      return !q || text.includes(q);
    }).sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    let sumGoods = 0, sumShip = 0, sumOtherFees = 0, sumTotal = 0, sumPaid = 0;
    const isAdmin = currentUserRole === 'admin';
    const isLocked = isSelectedBizPeriodLocked();

    const rows = filtered.map(po => {
      const t = calcPersonalOrderTotals(po);
      sumGoods += t.goodsVnd;
      sumShip += t.shipCnVn;
      sumOtherFees += t.warehouseFee + t.packFee + t.otherFee;
      sumTotal += t.totalCost;
      sumPaid += t.paidAmount;
      const payAcc = getAccountById(po.payAccountId);
      const paidViaBiz = Boolean(t.paidAmount > 0 && payAcc && payAcc.group === 'business');

      return `<tr>
        <td data-label="Sản phẩm & Ngày đặt">
          <div class="person">${esc(po.product || 'Đơn cá nhân')} ${po.platform ? platformPill(po.platform) : ''}</div>
          <div class="subline">Ngày đặt: <b>${dateText(po.date)}</b>${parseNum(po.goodsCny) > 0 ? ` · ¥${numFmt(po.goodsCny)} × ${money(po.rate)}` : ''}</div>
          ${po.note ? `<div class="note-box">${esc(po.note)}</div>` : ''}
          ${po.updatedAt ? `<span class="ts-stamp">🕒 ${esc(po.updatedAt)}</span>` : ''}
        </td>
        <td data-label="Chi tiết chi phí">
          <div>Tiền hàng: <b>${money(t.goodsVnd)} ₫</b></div>
          <div class="subline">VC TQ–VN: <b>${money(t.shipCnVn)} ₫</b> · Kho: <b>${money(t.warehouseFee)} ₫</b></div>
          <div class="subline">Đóng gói: <b>${money(t.packFee)} ₫</b> · Khác: <b>${money(t.otherFee)} ₫</b></div>
        </td>
        <td data-label="Tổng chi phí cá nhân">
          <div class="profit-num expense-color">${money(t.totalCost)} ₫</div>
          <div class="subline">Đã trả: <b class="income-color">${money(t.paidAmount)} ₫</b>${t.unpaidAmount > 0 ? ` · Còn: <b class="amber-color">${money(t.unpaidAmount)} ₫</b>` : ''}</div>
        </td>
        <td data-label="Thanh toán & Tài khoản">
          <div><span class="status ${po.paymentStatus === 'Đã thanh toán' ? 's-green' : po.paymentStatus === 'Thanh toán một phần' ? 's-amber' : 's-red'}">${esc(po.paymentStatus || 'Chưa thanh toán')}</span></div>
          <div class="subline" style="margin-top:4px">TK: <b>${esc(getAccountName(po.payAccountId))}</b></div>
          ${paidViaBiz ? `<div style="margin-top:3px"><span class="of-badge of-badge-warn" title="Chi cá nhân lấy từ tài khoản kinh doanh — không tính vào chi phí Logistics">Chi cá nhân qua TK KD</span></div>` : ''}
        </td>
        <td data-label="Thao tác">
          <div class="row-actions">
            ${!isLocked && t.unpaidAmount > 0 ? `<button type="button" class="iconbtn primary-tint" onclick="OwnerFinance.markPersonalOrderPaid('${po.id}')">✓ Đã TT</button>` : ''}
            ${isAdmin ? (isLocked
              ? `<button type="button" class="iconbtn" onclick="OwnerFinance.editPersonalOrder('${po.id}')">👁 Xem</button>`
              : `<button type="button" class="iconbtn" onclick="OwnerFinance.editPersonalOrder('${po.id}')">Sửa</button>
                 <button type="button" class="iconbtn danger-tint" onclick="OwnerFinance.deletePersonalOrder('${po.id}')">Xóa</button>`) : '<span class="subline">Chỉ Admin sửa</span>'}
          </div>
        </td>
      </tr>`;
    }).join('');

    const tfoot = rows ? `<tfoot>
      <tr>
        <td><b>Tổng cộng (${filtered.length} đơn cá nhân)</b></td>
        <td>Hàng: <b>${money(sumGoods)} ₫</b> · VC: <b>${money(sumShip)} ₫</b> · Kho/ĐG/Khác: <b>${money(sumOtherFees)} ₫</b></td>
        <td class="expense-color"><b>${money(sumTotal)} ₫</b></td>
        <td>Đã thanh toán: <b class="income-color">${money(sumPaid)} ₫</b></td>
        <td></td>
      </tr>
    </tfoot>` : '';

    const tableHtml = `<table>
      <thead><tr><th>Sản phẩm &amp; Ngày đặt</th><th>Chi tiết Tiền hàng &amp; Các phí</th><th>Tổng chi phí cá nhân</th><th>Trạng thái &amp; Tài khoản</th><th>Thao tác</th></tr></thead>
      <tbody>${rows}</tbody>${tfoot}
    </table>${rows ? '' : `<div class="empty">
      <div class="empty-ico">📦</div>
      <strong>Chưa có đơn hàng cá nhân nào trong kỳ đã chọn</strong>
      <p>Ghi nhận hàng hóa mua cho bản thân tại đây để tách biệt hoàn toàn khỏi doanh thu và lợi nhuận Logistics.</p>
      <button type="button" class="btn small primary" onclick="OwnerFinance.openNewPersonalOrder()">＋ Thêm đơn hàng cá nhân</button>
    </div>`}`;

    return { totalCount: all.length, filteredCount: filtered.length, sumTotal, sumPaid, tableHtml };
  }

  function renderOrdersTab(topToolbar) {
    const data = getPersonalOrdersTableData();
    const all = db.personalOrders || [];
    const unpaidCount = all.filter(po => calcPersonalOrderTotals(po).unpaidAmount > 0).length;

    return `<div class="section-stack">
      ${topToolbar}
      <div class="stage-strip" aria-label="Lọc trạng thái đơn hàng cá nhân">
        <button type="button" class="chip ${ownerOrderStatusFilter === '' ? 'active' : ''}" onclick="OwnerFinance.setOrderStatusFilter('')">Tất cả đơn cá nhân <span class="chip-count">${all.length}</span></button>
        <button type="button" class="chip ${ownerOrderStatusFilter === 'Chưa thanh toán' ? 'active' : ''}" onclick="OwnerFinance.setOrderStatusFilter('Chưa thanh toán')">Chưa thanh toán <span class="chip-count">${unpaidCount}</span></button>
        <button type="button" class="chip ${ownerOrderStatusFilter === 'Thanh toán một phần' ? 'active' : ''}" onclick="OwnerFinance.setOrderStatusFilter('Thanh toán một phần')">Thanh toán một phần</button>
        <button type="button" class="chip ${ownerOrderStatusFilter === 'Đã thanh toán' ? 'active' : ''}" onclick="OwnerFinance.setOrderStatusFilter('Đã thanh toán')">Đã thanh toán</button>
      </div>

      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">📦 Quản lý Đơn hàng cá nhân (Không thuộc khách hàng Logistics)</div>
            <div class="panel-sub">Công thức: <b>Tổng chi phí cá nhân = Tiền hàng + Phí vận chuyển TQ–VN + Phí kho + Phí đóng gói + Chi phí khác</b></div>
          </div>
          <div class="row-actions">
            <span class="result-count" id="ownerResultCount">${data.filteredCount} / ${data.totalCount} đơn</span>
            <button type="button" class="btn small primary" onclick="OwnerFinance.openNewPersonalOrder()">＋ Thêm đơn hàng cá nhân</button>
          </div>
        </div>
        <div class="filters">
          <div class="search">
            <span class="search-ico" aria-hidden="true">⌕</span>
            <input id="ownerSearchInput" class="field" placeholder="Tìm tên sản phẩm, sàn mua hàng, tài khoản thanh toán, ghi chú…" value="${esc(ownerSearch)}" oninput="OwnerFinance.handleSearch(this.value)">
          </div>
        </div>
        <div class="table-wrap" id="ownerTableArea">${data.tableHtml}</div>
      </section>
    </div>`;
  }

  function getHistoryTableData() {
    ensureOwnerCollections(db);
    const q = ownerSearch.toLowerCase();
    const all = db.ownerTransactions || [];
    const filtered = all.filter(tx => {
      if (!matchesOwnerPeriod(tx.date)) return false;
      if (ownerTxFilter && tx.type !== ownerTxFilter) return false;
      if (ownerAccountFilter && tx.fromAccountId !== ownerAccountFilter && tx.toAccountId !== ownerAccountFilter) return false;
      const meta = getTxTypeMeta(tx.type);
      const text = `${meta.label} ${tx.title || ''} ${tx.note || ''} ${getAccountName(tx.fromAccountId)} ${getAccountName(tx.toAccountId)} ${tx.date || ''}`.toLowerCase();
      return !q || text.includes(q);
    }).sort((a, b) => (b.date || '').localeCompare(a.date || '') || (Number(b.updatedAtMs) || 0) - (Number(a.updatedAtMs) || 0));

    let sumAmt = 0;
    const isAdmin = currentUserRole === 'admin';
    const isLocked = isSelectedBizPeriodLocked();

    const rows = filtered.map(tx => {
      const meta = getTxTypeMeta(tx.type);
      const amt = Math.round(parseNum(tx.amount));
      sumAmt += amt;
      const fromAcc = getAccountById(tx.fromAccountId);
      const toAcc = getAccountById(tx.toAccountId);
      const isOutflow = tx.type === 'personal_expense' || tx.type === 'personal_order';
      const hasImg = Boolean(tx.receiptImage && (tx.receiptImage.startsWith('data:image/') || safeUrl(tx.receiptImage) !== '#'));

      return `<tr>
        <td data-label="Ngày"><b>${dateText(tx.date)}</b>${tx.updatedAt ? `<div class="ts-stamp">🕒 ${esc(tx.updatedAt)}</div>` : ''}</td>
        <td data-label="Loại giao dịch">
          <span class="of-badge ${meta.badgeClass}">${meta.icon} ${esc(meta.label)}</span>
          ${tx.personalOrderId ? `<div class="subline" style="margin-top:3px">🔗 Liên kết Đơn cá nhân</div>` : ''}
        </td>
        <td data-label="Tài khoản Nguồn → Đích">
          <div>${fromAcc ? `Từ: <b>${esc(fromAcc.name)}</b>` : '—'}</div>
          ${toAcc ? `<div class="subline">→ Đến: <b class="income-color">${esc(toAcc.name)}</b></div>` : `<div class="subline">${fromAcc?.group === 'business' && isOutflow ? '<b class="amber-color">Chi cá nhân qua TK KD</b>' : 'Chi tiêu ra ngoài'}</div>`}
        </td>
        <td data-label="Nội dung & Chứng từ">
          <div class="person">${esc(tx.title || meta.label)}</div>
          ${tx.note ? `<div class="note-box">${esc(tx.note)}</div>` : ''}
          ${hasImg ? `<div style="margin-top:4px"><button type="button" class="iconbtn" onclick="OwnerFinance.previewReceipt('${tx.id}')">🖼️ Xem chứng từ</button></div>` : ''}
        </td>
        <td data-label="Số tiền">
          <b class="${isOutflow ? 'expense-color' : tx.type === 'capital_in' ? 'blue-color' : 'amber-color'}" style="font-size:14px">${isOutflow ? '−' : ''}${money(amt)} ₫</b>
        </td>
        <td data-label="Thao tác">
          <div class="row-actions">
            ${tx.personalOrderId
              ? (isAdmin ? `<button type="button" class="iconbtn" onclick="OwnerFinance.editPersonalOrder('${tx.personalOrderId}')">${isLocked ? '👁 Xem đơn' : 'Sửa ở Đơn'}</button>` : '<span class="subline">Chỉ Admin sửa</span>')
              : (isAdmin
                  ? (isLocked
                      ? `<button type="button" class="iconbtn" onclick="OwnerFinance.editTx('${tx.id}')">👁 Xem</button>`
                      : `<button type="button" class="iconbtn" onclick="OwnerFinance.editTx('${tx.id}')">Sửa</button>
                         <button type="button" class="iconbtn danger-tint" onclick="OwnerFinance.deleteTx('${tx.id}')">Xóa</button>`)
                  : '<span class="subline">Chỉ Admin sửa</span>')}
          </div>
        </td>
      </tr>`;
    }).join('');

    const tfoot = rows ? `<tfoot>
      <tr>
        <td colspan="4"><b>Tổng giá trị luân chuyển / chi trên danh sách đang lọc (${filtered.length} giao dịch)</b></td>
        <td><b>${money(sumAmt)} ₫</b></td>
        <td></td>
      </tr>
    </tfoot>` : '';

    const tableHtml = `<table>
      <thead><tr><th>Ngày</th><th>Loại giao dịch</th><th>Tài khoản Nguồn → Đích</th><th>Nội dung &amp; Chứng từ</th><th>Số tiền</th><th>Thao tác</th></tr></thead>
      <tbody>${rows}</tbody>${tfoot}
    </table>${rows ? '' : `<div class="empty">
      <div class="empty-ico">📜</div>
      <strong>Chưa có giao dịch tài chính cá nhân nào phù hợp</strong>
      <p>Bấm "+ Ghi giao dịch cá nhân" để bắt đầu theo dõi bổ sung vốn, rút tiền, chi tiêu riêng hoặc chuyển khoản nội bộ.</p>
      <button type="button" class="btn small primary" onclick="OwnerFinance.openNewTx('capital_in')">＋ Ghi giao dịch mới</button>
    </div>`}`;

    return { totalCount: all.length, filteredCount: filtered.length, tableHtml };
  }

  function renderHistoryTab(topToolbar) {
    const data = getHistoryTableData();
    const accounts = db.ownerAccounts || [];
    const allInPeriod = (db.ownerTransactions || []).filter(tx => matchesOwnerPeriod(tx.date));

    return `<div class="section-stack">
      ${topToolbar}
      <div class="stage-strip" aria-label="Lọc theo 5 loại giao dịch cá nhân">
        <button type="button" class="chip ${ownerTxFilter === '' ? 'active' : ''}" onclick="OwnerFinance.setTxFilter('')">Tất cả <span class="chip-count">${allInPeriod.length}</span></button>
        ${OWNER_TX_TYPES.map(t => {
          const cnt = allInPeriod.filter(x => x.type === t.val).length;
          return `<button type="button" class="chip ${ownerTxFilter === t.val ? 'active' : ''}" onclick="OwnerFinance.setTxFilter('${t.val}')">${t.icon} ${esc(t.label)} <span class="chip-count">${cnt}</span></button>`;
        }).join('')}
      </div>

      <section class="panel">
        <div class="panel-head">
          <div>
            <div class="panel-title">📜 Lịch sử Giao dịch Tài chính Cá nhân (Đối soát chi tiết)</div>
            <div class="panel-sub">Lưu trữ dài hạn &amp; đồng bộ 2 chiều qua Firebase · Chỉnh sửa và xóa tuân theo phân quyền Admin</div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn small" onclick="OwnerFinance.exportHistoryCsv()">📊 Xuất Excel</button>
            <span class="result-count" id="ownerResultCount">${data.filteredCount} / ${data.totalCount} giao dịch</span>
          </div>
        </div>
        <div class="filters">
          <div class="search">
            <span class="search-ico" aria-hidden="true">⌕</span>
            <input id="ownerSearchInput" class="field" placeholder="Tìm nội dung giao dịch, ghi chú, tên tài khoản…" value="${esc(ownerSearch)}" oninput="OwnerFinance.handleSearch(this.value)">
          </div>
          <select class="select" aria-label="Lọc theo tài khoản" onchange="OwnerFinance.setAccountFilter(this.value)">
            <option value="">Mọi tài khoản</option>
            ${accounts.map(a => `<option value="${esc(a.id)}" ${ownerAccountFilter === a.id ? 'selected' : ''}>${a.group === 'business' ? '🏢 ' : '👤 '}${esc(a.name)}</option>`).join('')}
          </select>
        </div>
        <div class="table-wrap" id="ownerTableArea">${data.tableHtml}</div>
      </section>
    </div>`;
  }

  function renderPage() {
    ensureOwnerCollections(db);
    ensureDateDefaults();
    const summary = calcOwnerFinanceSummary();
    const txTotal = (db.ownerTransactions || []).filter(tx => tx && tx.id && matchesOwnerPeriod(tx.date)).length;
    const poTotal = (db.personalOrders || []).filter(po => po && po.id && matchesOwnerPeriod(po.date)).length;
    const contextBarHtml = typeof renderActivePeriodContextBar === 'function' ? renderActivePeriodContextBar() : '';

    const topToolbar = `${contextBarHtml}<div class="toolbar-row">
      <div class="subtabs" role="tablist" aria-label="4 Chức năng Tài chính Cá nhân">
        <button type="button" class="subtab ${ownerTab === 'overview' ? 'active' : ''}" onclick="OwnerFinance.setTab('overview')">📊 A. Tổng quan &amp; Dashboard</button>
        <button type="button" class="subtab ${ownerTab === 'record' ? 'active' : ''}" onclick="OwnerFinance.setTab('record')">💸 B. Ghi giao dịch</button>
        <button type="button" class="subtab ${ownerTab === 'orders' ? 'active' : ''}" onclick="OwnerFinance.setTab('orders')">📦 C. Đơn hàng cá nhân <span class="chip-count">${poTotal}</span></button>
        <button type="button" class="subtab ${ownerTab === 'history' ? 'active' : ''}" onclick="OwnerFinance.setTab('history')">📜 D. Lịch sử giao dịch <span class="chip-count">${txTotal}</span></button>
      </div>
      ${renderPeriodBar()}
    </div>`;

    const bodyHtml =
      ownerTab === 'record' ? renderRecordTab(topToolbar, summary) :
      ownerTab === 'orders' ? renderOrdersTab(topToolbar) :
      ownerTab === 'history' ? renderHistoryTab(topToolbar) :
      renderOverviewTab(topToolbar, summary);
    return `<div class="owner-finance-root" data-owner-finance-root="1">${bodyHtml}</div>`;
  }

  // ==================== MODAL BIỂU MẪU (Tận dụng chung Modal hiện có của App) ====================
  function openNewTx(defaultType = 'capital_in') {
    ensureOwnerCollections(db);
    if (typeof guardClosedPeriodWrite === 'function' && guardClosedPeriodWrite(undefined, 'ghi giao dịch cá nhân mới')) return;
    pendingReceiptDataUrl = '';
    const preset = { type: defaultType, date: dateKey() };
    if (defaultType === 'capital_in') {
      preset.fromAccountId = getDefaultAccountId('personal');
      preset.toAccountId = getDefaultAccountId('business');
    } else if (defaultType === 'owner_withdraw') {
      preset.fromAccountId = getDefaultAccountId('business');
      preset.toAccountId = getDefaultAccountId('personal');
    } else if (defaultType === 'internal_transfer') {
      const accs = db.ownerAccounts || [];
      preset.fromAccountId = accs[1]?.id || accs[0]?.id || '';
      preset.toAccountId = accs[2]?.id || accs[0]?.id || '';
    } else {
      preset.fromAccountId = getDefaultAccountId('personal');
      preset.toAccountId = '';
    }
    openNew('owner_tx', preset);
  }

  function editTx(id) {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền chỉnh sửa giao dịch Tài chính Cá nhân.');
      return;
    }
    pendingReceiptDataUrl = '';
    editRecord('owner_tx', id);
  }

  function openNewPersonalOrder() {
    ensureOwnerCollections(db);
    if (typeof guardClosedPeriodWrite === 'function' && guardClosedPeriodWrite(undefined, 'thêm đơn hàng cá nhân mới')) return;
    openNew('personal_order', {
      date: dateKey(),
      paymentStatus: 'Chưa thanh toán',
      payAccountId: getDefaultAccountId('personal')
    });
  }

  function editPersonalOrder(id) {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền chỉnh sửa Đơn hàng cá nhân.');
      return;
    }
    editRecord('personal_order', id);
  }

  function openNewAccount() {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền thêm hoặc sửa tài khoản.');
      return;
    }
    openNew('owner_account', { group: 'personal', openingBalance: 0 });
  }

  function editAccount(id) {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền sửa số dư tài khoản.');
      return;
    }
    editRecord('owner_account', id);
  }

  function renderModalFields(kind, o = {}) {
    ensureOwnerCollections(db);
    const accs = db.ownerAccounts || [];
    const accOpts = (selectedId, allowEmpty = false) =>
      (allowEmpty ? '<option value="">-- Không chọn --</option>' : '') +
      accs.map(a => `<option value="${esc(a.id)}" ${a.id === selectedId ? 'selected' : ''}>${a.group === 'business' ? '🏢 ' : '👤 '}${esc(a.name)}</option>`).join('');

    if (kind === 'owner_account') {
      document.getElementById('formFields').innerHTML = `
        <div class="form-card">
          <div class="form-card-title"><span>🏦 Thông tin Tài khoản theo dõi</span></div>
          ${field('name', 'Tên tài khoản', o.name || '', 'text', true, true, 'VD: Tài khoản phụ Techcombank, Ví tiền mặt…')}
          <div class="full">
            <label for="f_group">Nhóm tài khoản *</label>
            <select id="f_group" class="select">
              <option value="personal" ${o.group !== 'business' ? 'selected' : ''}>👤 Tài khoản Cá nhân (Của chủ sở hữu)</option>
              <option value="business" ${o.group === 'business' ? 'selected' : ''}>🏢 Tài khoản Kinh doanh (Vận hành Logistics)</option>
            </select>
          </div>
          ${field('openingBalance', 'Số dư ban đầu thực tế (₫)', o.openingBalance ?? 0, 'money', false, true, 'VD: 29.669.088')}
          ${field('note', 'Ghi chú tài khoản', o.note || '', 'text', false, true, 'Số đuôi ngân hàng, mục đích sử dụng…')}
        </div>
      `;
      return true;
    }

    if (kind === 'owner_tx') {
      const txType = o.type || 'capital_in';
      const needsDest = ['capital_in', 'owner_withdraw', 'internal_transfer'].includes(txType);
      pendingReceiptDataUrl = o.receiptImage || '';
      const hasPreview = Boolean(pendingReceiptDataUrl && (pendingReceiptDataUrl.startsWith('data:image/') || safeUrl(pendingReceiptDataUrl) !== '#'));

      document.getElementById('formFields').innerHTML = `
        <div class="form-card">
          <div class="form-card-title"><span>💸 Ghi nhận Giao dịch Tài chính Cá nhân</span></div>
          <div class="full">
            <label for="f_type">Loại giao dịch *</label>
            <select id="f_type" class="select" onchange="OwnerFinance.onTxTypeChange(this.value)">
              ${OWNER_TX_TYPES.map(t => `<option value="${t.val}" ${txType === t.val ? 'selected' : ''}>${t.icon} ${esc(t.label)} — ${esc(t.desc)}</option>`).join('')}
            </select>
          </div>
          ${field('date', 'Ngày giao dịch', o.date || dateKey(), 'date', true)}
          ${field('amount', 'Số tiền (₫)', o.amount ?? '', 'money', true, false, 'VD: 1.000.000 hoặc 500k')}
          <div>
            <label for="f_fromAccountId">Tài khoản nguồn (Trừ tiền) *</label>
            <select id="f_fromAccountId" class="select" onchange="OwnerFinance.updateModalPreview('owner_tx')">${accOpts(o.fromAccountId || getDefaultAccountId('personal'))}</select>
          </div>
          <div id="ofDestAccountWrap" class="${needsDest ? '' : 'hidden'}">
            <label for="f_toAccountId">Tài khoản đích (Cộng tiền) *</label>
            <select id="f_toAccountId" class="select" onchange="OwnerFinance.updateModalPreview('owner_tx')">${accOpts(o.toAccountId || getDefaultAccountId('business'), !needsDest)}</select>
          </div>
          ${field('title', 'Nội dung giao dịch', o.title || '', 'text', true, true, 'VD: Bổ sung vốn trả cước kho, Rút tiền sinh hoạt, Ăn uống, Chuyển tiền nội bộ…')}
          <div class="full">
            <label for="f_receiptUrl">Hình ảnh chứng từ / Biên lai chuyển khoản (Dán link ảnh hoặc tải ảnh từ máy)</label>
            <div class="input-with-btn">
              <input id="f_receiptUrl" class="field" type="text" value="${esc(pendingReceiptDataUrl.startsWith('data:image/') ? '' : pendingReceiptDataUrl)}" placeholder="Dán link https://... hoặc bấm Chọn ảnh bên cạnh" oninput="OwnerFinance.onReceiptUrlInput(this.value)">
              <label class="btn small" style="cursor:pointer;margin:0">📷 Chọn ảnh<input type="file" accept="image/*" style="display:none" onchange="OwnerFinance.handleReceiptFile(event)"></label>
              ${hasPreview ? `<button type="button" class="btn small danger-outline" onclick="OwnerFinance.clearReceiptImage()">Xóa ảnh</button>` : ''}
            </div>
            <div id="ofReceiptPreviewWrap" style="margin-top:6px">${hasPreview ? `<img src="${pendingReceiptDataUrl.startsWith('data:image/') ? pendingReceiptDataUrl : safeUrl(pendingReceiptDataUrl)}" alt="Chứng từ" class="of-receipt-thumb">` : ''}</div>
          </div>
          <div class="full">
            <label for="f_note">Ghi chú (Tự động gắn ngày giờ khi lưu)</label>
            <textarea id="f_note" class="field" placeholder="Ghi chú đối soát thêm…">${esc(o.note || '')}</textarea>
          </div>
        </div>
      `;
      return true;
    }

    if (kind === 'personal_order') {
      const currentPlat = normalizePlatformName(o.platform || '');
      document.getElementById('formFields').innerHTML = `
        <div class="form-card">
          <div class="form-card-title"><span>📦 Thông tin Đơn hàng Cá nhân (Tách biệt khỏi Logistics)</span></div>
          ${field('product', 'Tên sản phẩm mua cho bản thân', o.product || '', 'text', true, false, 'VD: Giày chạy bộ, Phụ kiện máy ảnh…')}
          ${field('date', 'Ngày đặt hàng', o.date || dateKey(), 'date', true)}
          <div class="full">
            <label>Mua ở App / Sàn nào (Tùy chọn)</label>
            <input type="hidden" id="f_platform" value="${esc(currentPlat)}">
            <div class="shop-picker" role="group" aria-label="Chọn app mua hàng cá nhân">
              ${shopPlatforms.map(p => `<button type="button" class="shop-opt ${currentPlat === p ? 'active' : ''}" data-shop="${esc(p)}" onclick="selectOrderPlatform('${esc(p)}')">${esc(p)}</button>`).join('')}
            </div>
          </div>
          <div class="cny-box">
            ${field('goodsCny', 'Giá trị hàng (CNY - ¥)', o.goodsCny ?? '', 'decimal', false, false, 'VD: 200', 'oninput="OwnerFinance.syncPersonalOrderVnd()"')}
            ${field('rate', 'Tỷ giá quy đổi (₫)', o.rate ?? '', 'decimal', false, false, 'VD: 3912', 'oninput="OwnerFinance.syncPersonalOrderVnd()"')}
            ${field('goodsVnd', 'Tiền hàng (VND - ₫)', o.goodsVnd ?? '', 'money', false, false, 'Tự tính hoặc nhập thẳng VND')}
          </div>
          ${field('shipCnVn', 'Phí vận chuyển Trung Quốc – Việt Nam (₫)', o.shipCnVn ?? '', 'money', false, false, 'VD: 80000')}
          ${field('warehouseFee', 'Phí kho (₫)', o.warehouseFee ?? '', 'money', false, false, 'VD: 20000')}
          ${field('packFee', 'Phí đóng gói (₫)', o.packFee ?? '', 'money', false, false, 'VD: 15000')}
          ${field('otherFee', 'Các chi phí khác (₫)', o.otherFee ?? '', 'money', false, false, 'VD: 0')}
          ${selectField('paymentStatus', 'Trạng thái thanh toán', PERSONAL_ORDER_PAY_STATUSES, o.paymentStatus || 'Chưa thanh toán', false, "OwnerFinance.updateModalPreview('personal_order')")}
          ${field('paidAmount', 'Số tiền đã thanh toán (₫) (nếu trả 1 phần)', o.paidAmount ?? '', 'money', false, false, 'Tự tính đủ nếu chọn Đã thanh toán')}
          <div class="full">
            <label for="f_payAccountId">Tài khoản dùng để thanh toán</label>
            <select id="f_payAccountId" class="select" onchange="OwnerFinance.updateModalPreview('personal_order')">${accOpts(o.payAccountId || getDefaultAccountId('personal'))}</select>
            <span class="field-hint">Nếu chọn <b>Tài khoản Kinh doanh</b>, hệ thống ghi nhận đây là <b>Chi cá nhân của chủ sở hữu</b> — tuyệt đối không tính vào chi phí hay lợi nhuận Logistics.</span>
          </div>
          <div class="full">
            <label for="f_note">Ghi chú đơn hàng cá nhân</label>
            <textarea id="f_note" class="field" placeholder="Mã vận đơn cá nhân, phân loại màu/size…">${esc(o.note || '')}</textarea>
          </div>
        </div>
      `;
      return true;
    }

    return false;
  }

  function onTxTypeChange(txType) {
    const destWrap = document.getElementById('ofDestAccountWrap');
    const fromSel = document.getElementById('f_fromAccountId');
    const toSel = document.getElementById('f_toAccountId');
    const needsDest = ['capital_in', 'owner_withdraw', 'internal_transfer'].includes(txType);
    if (destWrap) destWrap.classList.toggle('hidden', !needsDest);

    if (txType === 'capital_in') {
      if (fromSel) fromSel.value = getDefaultAccountId('personal');
      if (toSel) toSel.value = getDefaultAccountId('business');
    } else if (txType === 'owner_withdraw') {
      if (fromSel) fromSel.value = getDefaultAccountId('business');
      if (toSel) toSel.value = getDefaultAccountId('personal');
    } else if (txType === 'internal_transfer') {
      const accs = db.ownerAccounts || [];
      if (fromSel && toSel && fromSel.value === toSel.value && accs.length >= 2) {
        toSel.value = accs.find(a => a.id !== fromSel.value)?.id || toSel.value;
      }
    }
    updateModalPreview('owner_tx');
  }

  function syncPersonalOrderVnd() {
    const cny = parseNum(val('goodsCny'));
    const rate = parseNum(val('rate'));
    const vndEl = document.getElementById('f_goodsVnd');
    if (vndEl && cny > 0 && rate > 0) {
      vndEl.value = String(Math.round(cny * rate));
    }
    updateModalPreview('personal_order');
  }

  function updateModalPreview(kind) {
    const zone = document.getElementById('calcPreviewZone');
    if (!zone) return;

    if (kind === 'owner_tx') {
      const type = val('type') || 'capital_in';
      const meta = getTxTypeMeta(type);
      const amt = Math.max(0, Math.round(parseNum(val('amount'))));
      const fromName = getAccountName(val('fromAccountId'));
      const needsDest = ['capital_in', 'owner_withdraw', 'internal_transfer'].includes(type);
      const toName = needsDest ? getAccountName(val('toAccountId')) : 'Chi tiêu cá nhân';

      zone.innerHTML = `<div class="ai-calc-box">
        <div class="ai-calc-top">
          <strong style="font-size:13.5px">${meta.icon} Xem trước định khoản: <span class="blue-color">${esc(meta.label)}</span></strong>
          <span style="font-size:12px;color:var(--muted)">🛡️ Lợi nhuận &amp; Doanh thu Logistics: <b>Không thay đổi (0 ₫)</b></span>
        </div>
        <div class="ai-calc-metrics" style="grid-template-columns:repeat(3,minmax(0,1fr))">
          <div class="ai-mini"><span>Tài khoản nguồn (${esc(fromName)})</span><b class="expense-color">−${money(amt)} ₫</b></div>
          <div class="ai-mini"><span>${needsDest ? `Tài khoản đích (${esc(toName)})` : 'Phân loại hạch toán'}</span><b class="${needsDest ? 'income-color' : 'amber-color'}">${needsDest ? `+${money(amt)} ₫` : 'Chi cá nhân chủ sở hữu'}</b></div>
          <div class="ai-mini"><span>Tác động Lãi Logistics</span><b class="income-color">0 ₫ (Tách biệt)</b></div>
        </div>
      </div>`;
      return;
    }

    if (kind === 'personal_order') {
      const draft = {
        goodsCny: val('goodsCny'),
        rate: val('rate'),
        goodsVnd: val('goodsVnd'),
        shipCnVn: val('shipCnVn'),
        warehouseFee: val('warehouseFee'),
        packFee: val('packFee'),
        otherFee: val('otherFee'),
        paymentStatus: val('paymentStatus'),
        paidAmount: val('paidAmount')
      };
      const t = calcPersonalOrderTotals(draft);
      const payAcc = getAccountById(val('payAccountId'));
      const bizNote = payAcc && payAcc.group === 'business' && t.paidAmount > 0
        ? ' · <b class="amber-color">Trừ TK Kinh doanh (Chi cá nhân, KHÔNG tính chi phí Logistics)</b>'
        : '';

      zone.innerHTML = `<div class="ai-calc-box">
        <div class="ai-calc-top">
          <strong style="font-size:13.5px">📦 Tổng chi phí đơn cá nhân: <span class="expense-color" style="font-size:17px">${money(t.totalCost)} ₫</span></strong>
          <span style="font-size:12px;color:var(--muted)">Đã trả: <b class="income-color">${money(t.paidAmount)} ₫</b>${bizNote}</span>
        </div>
        <div class="ai-calc-metrics" style="grid-template-columns:repeat(5,minmax(0,1fr))">
          <div class="ai-mini"><span>Tiền hàng</span><b>${money(t.goodsVnd)} ₫</b></div>
          <div class="ai-mini"><span>Phí VC TQ–VN</span><b>${money(t.shipCnVn)} ₫</b></div>
          <div class="ai-mini"><span>Phí kho</span><b>${money(t.warehouseFee)} ₫</b></div>
          <div class="ai-mini"><span>Đóng gói</span><b>${money(t.packFee)} ₫</b></div>
          <div class="ai-mini"><span>Chi phí khác</span><b>${money(t.otherFee)} ₫</b></div>
        </div>
      </div>`;
    }
  }

  function handleReceiptFile(e) {
    const file = e.target?.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          const maxSide = 720;
          let w = img.width, h = img.height;
          if (w > maxSide || h > maxSide) {
            if (w >= h) { h = Math.round((h * maxSide) / w); w = maxSide; }
            else { w = Math.round((w * maxSide) / h); h = maxSide; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          pendingReceiptDataUrl = canvas.toDataURL('image/jpeg', 0.72);
        } catch {
          pendingReceiptDataUrl = String(reader.result || '');
        }
        const wrap = document.getElementById('ofReceiptPreviewWrap');
        if (wrap) wrap.innerHTML = `<img src="${pendingReceiptDataUrl}" alt="Chứng từ" class="of-receipt-thumb">`;
        toast('📷 Đã đính kèm ảnh chứng từ (tự nén gọn)');
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  function onReceiptUrlInput(urlVal) {
    pendingReceiptDataUrl = String(urlVal || '').trim();
    const wrap = document.getElementById('ofReceiptPreviewWrap');
    if (wrap) {
      const safe = pendingReceiptDataUrl && safeUrl(pendingReceiptDataUrl) !== '#' ? safeUrl(pendingReceiptDataUrl) : '';
      wrap.innerHTML = safe ? `<img src="${safe}" alt="Chứng từ" class="of-receipt-thumb">` : '';
    }
  }

  function clearReceiptImage() {
    pendingReceiptDataUrl = '';
    const urlInp = document.getElementById('f_receiptUrl');
    if (urlInp) urlInp.value = '';
    const wrap = document.getElementById('ofReceiptPreviewWrap');
    if (wrap) wrap.innerHTML = '';
  }

  function previewReceipt(txId) {
    const tx = (db.ownerTransactions || []).find(t => t.id === txId);
    if (!tx || !tx.receiptImage) return;
    const src = tx.receiptImage.startsWith('data:image/') ? tx.receiptImage : safeUrl(tx.receiptImage);
    const w = window.open('', '_blank', 'noopener');
    if (w) {
      w.document.write(`<!doctype html><html><head><title>Chứng từ - ${esc(tx.title || '')}</title></head><body style="margin:0;background:#0f172a;display:grid;place-items:center;min-height:100vh"><img src="${src}" style="max-width:96vw;max-height:94vh;border-radius:8px;box-shadow:0 12px 40px rgba(0,0,0,0.45)"></body></html>`);
      w.document.close();
    }
  }

  function saveModalRecord(kind, id, stamp, stampFull, nowMs) {
    ensureOwnerCollections(db);

    if (kind === 'owner_account') {
      const name = val('name');
      if (!name) {
        showFormError('Vui lòng nhập Tên tài khoản.', 'name');
        return true;
      }
      const prev = db.ownerAccounts.find(x => x.id === id);
      const item = {
        id: id || ('acc_' + makeId()),
        name,
        group: val('group') === 'business' ? 'business' : 'personal',
        openingBalance: Math.round(parseNum(val('openingBalance'))),
        note: val('note'),
        updatedAt: stamp,
        updatedAtMs: nowMs
      };
      db.ownerAccounts = prev ? db.ownerAccounts.map(x => x.id === id ? item : x) : [...db.ownerAccounts, item];
      addAuditLog(prev ? 'Sửa tài khoản cá nhân/KD' : 'Thêm tài khoản mới', item.name, `Số dư đầu kỳ: ${money(item.openingBalance)} ₫ (${item.group === 'business' ? 'Kinh doanh' : 'Cá nhân'})`);
      if (!persist()) return true;
      closeModal();
      render();
      toast(`✓ Đã lưu tài khoản "${item.name}"`);
      return true;
    }

    if (kind === 'owner_tx') {
      const type = val('type') || 'capital_in';
      const amount = Math.round(parseNum(val('amount')));
      const fromAccountId = val('fromAccountId');
      const needsDest = ['capital_in', 'owner_withdraw', 'internal_transfer'].includes(type);
      const toAccountId = needsDest ? val('toAccountId') : '';
      const title = val('title');

      if (amount <= 0) {
        showFormError('Vui lòng nhập Số tiền lớn hơn 0.', 'amount');
        return true;
      }
      if (!fromAccountId) {
        showFormError('Vui lòng chọn Tài khoản nguồn.', 'fromAccountId');
        return true;
      }
      if (needsDest && !toAccountId) {
        showFormError('Vui lòng chọn Tài khoản đích.', 'toAccountId');
        return true;
      }
      if (needsDest && fromAccountId === toAccountId) {
        showFormError('Tài khoản nguồn và Tài khoản đích không được trùng nhau.', 'toAccountId');
        return true;
      }
      if (!title) {
        showFormError('Vui lòng nhập Nội dung giao dịch.', 'title');
        return true;
      }

      const prev = db.ownerTransactions.find(x => x.id === id);
      const nextDate = val('date') || dateKey();
      if (typeof guardClosedPeriodWrite === 'function') {
        if (prev?.date && guardClosedPeriodWrite(prev.date, 'chỉnh sửa giao dịch thuộc kỳ đã chốt')) return true;
        if (guardClosedPeriodWrite(nextDate, 'ghi giao dịch vào kỳ đã chốt')) return true;
      }
      const history = Array.isArray(prev?.history) ? [...prev.history] : [];
      const meta = getTxTypeMeta(type);
      const rawUrl = val('receiptUrl');
      const receiptImage = rawUrl ? normalizeUrl(rawUrl) : (pendingReceiptDataUrl || prev?.receiptImage || '');

      const item = {
        id: id || ('otx_' + makeId()),
        date: val('date') || dateKey(),
        type,
        amount,
        fromAccountId,
        toAccountId,
        title,
        note: stampNote(val('note'), prev?.note || ''),
        receiptImage,
        personalOrderId: prev?.personalOrderId || '',
        updatedAt: stamp,
        updatedAtMs: nowMs,
        history
      };
      const detail = `${meta.label}: ${money(item.amount)} ₫ (${getAccountName(item.fromAccountId)}${item.toAccountId ? ' → ' + getAccountName(item.toAccountId) : ''}) · ${item.title}`;
      item.history.unshift({ time: stampFull, action: prev ? 'Chỉnh sửa' : 'Ghi mới', detail });
      addAuditLog(prev ? 'Sửa giao dịch cá nhân' : 'Ghi giao dịch cá nhân', meta.label, detail);

      db.ownerTransactions = prev ? db.ownerTransactions.map(x => x.id === id ? item : x) : [item, ...db.ownerTransactions];
      pendingReceiptDataUrl = '';
      if (!persist()) return true;
      closeModal();
      render();
      toast(`✓ Đã lưu giao dịch ${meta.label} (${money(item.amount)} ₫)`);
      return true;
    }

    if (kind === 'personal_order') {
      const product = val('product');
      if (!product) {
        showFormError('Vui lòng nhập Tên sản phẩm.', 'product');
        return true;
      }
      const prev = db.personalOrders.find(x => x.id === id);
      const nextPoDate = val('date') || dateKey();
      if (typeof guardClosedPeriodWrite === 'function') {
        if (prev?.date && guardClosedPeriodWrite(prev.date, 'chỉnh sửa đơn cá nhân thuộc kỳ đã chốt')) return true;
        if (guardClosedPeriodWrite(nextPoDate, 'lưu đơn cá nhân vào kỳ đã chốt')) return true;
      }
      const history = Array.isArray(prev?.history) ? [...prev.history] : [];
      const draft = {
        goodsCny: parseNum(val('goodsCny')),
        rate: parseNum(val('rate')),
        goodsVnd: parseNum(val('goodsVnd')),
        shipCnVn: parseNum(val('shipCnVn')),
        warehouseFee: parseNum(val('warehouseFee')),
        packFee: parseNum(val('packFee')),
        otherFee: parseNum(val('otherFee')),
        paymentStatus: val('paymentStatus') || 'Chưa thanh toán',
        paidAmount: parseNum(val('paidAmount'))
      };
      const totals = calcPersonalOrderTotals(draft);

      const item = {
        id: id || ('po_' + makeId()),
        date: val('date') || dateKey(),
        product,
        platform: normalizePlatformName(val('platform')),
        goodsCny: draft.goodsCny,
        rate: draft.rate,
        goodsVnd: totals.goodsVnd,
        shipCnVn: totals.shipCnVn,
        warehouseFee: totals.warehouseFee,
        packFee: totals.packFee,
        otherFee: totals.otherFee,
        totalCost: totals.totalCost,
        paymentStatus: draft.paymentStatus,
        paidAmount: totals.paidAmount,
        payAccountId: val('payAccountId') || getDefaultAccountId('personal'),
        note: stampNote(val('note'), prev?.note || ''),
        updatedAt: stamp,
        updatedAtMs: nowMs,
        history
      };
      const detail = `${item.product} · Tổng ${money(item.totalCost)} ₫ (${item.paymentStatus} · Đã trả ${money(item.paidAmount)} ₫ qua ${getAccountName(item.payAccountId)})`;
      item.history.unshift({ time: stampFull, action: prev ? 'Chỉnh sửa' : 'Tạo mới', detail });
      addAuditLog(prev ? 'Sửa đơn hàng cá nhân' : 'Thêm đơn hàng cá nhân', item.product, detail);

      db.personalOrders = prev ? db.personalOrders.map(x => x.id === id ? item : x) : [item, ...db.personalOrders];
      // Tự đồng bộ 1-1 bút toán chi cá nhân trong ownerTransactions (KHÔNG bao giờ trùng lặp)
      syncLinkedTransactionForPersonalOrder(item, stamp, stampFull, nowMs);

      if (!persist()) return true;
      closeModal();
      render();
      toast(`✓ Đã lưu Đơn hàng cá nhân (${money(item.totalCost)} ₫ · Tách biệt Logistics)`);
      return true;
    }

    return false;
  }

  function markPersonalOrderPaid(id) {
    ensureOwnerCollections(db);
    const po = db.personalOrders.find(x => x.id === id);
    if (!po) return;
    if (typeof guardClosedPeriodWrite === 'function' && guardClosedPeriodWrite(po.date, 'cập nhật thanh toán đơn cá nhân thuộc kỳ đã chốt')) return;
    const totals = calcPersonalOrderTotals(po);
    const stamp = nowStamp();
    const stampFull = nowStamp(true);
    const nowMs = Date.now();
    po.paymentStatus = 'Đã thanh toán';
    po.paidAmount = totals.totalCost;
    po.updatedAt = stamp;
    po.updatedAtMs = nowMs;
    if (!Array.isArray(po.history)) po.history = [];
    po.history.unshift({ time: stampFull, action: 'Thanh toán đủ', detail: `Đã thanh toán ${money(totals.totalCost)} ₫ qua ${getAccountName(po.payAccountId)}` });
    syncLinkedTransactionForPersonalOrder(po, stamp, stampFull, nowMs);
    addAuditLog('Thanh toán đơn cá nhân', po.product, `Đã trả ${money(totals.totalCost)} ₫ qua ${getAccountName(po.payAccountId)} (Không tính chi phí Logistics)`);
    persist();
    render();
    toast(`✓ Đã thanh toán đơn cá nhân ${money(totals.totalCost)} ₫`);
  }

  function deleteTx(id) {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền xóa giao dịch.');
      return;
    }
    const tx = (db.ownerTransactions || []).find(x => x.id === id);
    if (!tx) return;
    if (typeof guardClosedPeriodWrite === 'function' && guardClosedPeriodWrite(tx.date, 'xóa giao dịch cá nhân thuộc kỳ đã chốt')) return;
    if (!confirm(`Xóa giao dịch "${tx.title}" (${money(tx.amount)} ₫)?`)) return;
    saveAutoSnapshot(`Trước khi xóa GD cá nhân ${tx.title}`, true);
    markDeletedId(id);
    db.ownerTransactions = (db.ownerTransactions || []).filter(x => x.id !== id);
    addAuditLog('Xóa giao dịch cá nhân', tx.title, `Đã xóa ${money(tx.amount)} ₫`);
    persist();
    render();
    toast('Đã xóa giao dịch cá nhân (đã tạo mốc dự phòng)');
  }

  function deletePersonalOrder(id) {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền xóa Đơn hàng cá nhân.');
      return;
    }
    const po = (db.personalOrders || []).find(x => x.id === id);
    if (!po) return;
    if (typeof guardClosedPeriodWrite === 'function' && guardClosedPeriodWrite(po.date, 'xóa đơn hàng cá nhân thuộc kỳ đã chốt')) return;
    if (!confirm(`Xóa đơn hàng cá nhân "${po.product}" (${money(calcPersonalOrderTotals(po).totalCost)} ₫)? (Giao dịch thanh toán liên kết cũng sẽ được gỡ bỏ để cân bằng số dư).`)) return;
    saveAutoSnapshot(`Trước khi xóa đơn cá nhân ${po.product}`, true);
    markDeletedId(id);
    const linkedIds = (db.ownerTransactions || []).filter(t => t.id === `otx_po_${id}` || t.personalOrderId === id).map(t => t.id);
    linkedIds.forEach(lid => markDeletedId(lid));
    db.ownerTransactions = (db.ownerTransactions || []).filter(t => !linkedIds.includes(t.id));
    db.personalOrders = (db.personalOrders || []).filter(x => x.id !== id);
    addAuditLog('Xóa đơn hàng cá nhân', po.product, `Đã xóa đơn cá nhân và ${linkedIds.length} bút toán liên kết`);
    persist();
    render();
    toast('Đã xóa đơn hàng cá nhân (đã tạo mốc dự phòng)');
  }

  function deleteAccount(id) {
    if (currentUserRole !== 'admin') {
      alert('Chỉ tài khoản Admin mới có quyền xóa tài khoản.');
      return;
    }
    const acc = (db.ownerAccounts || []).find(x => x.id === id);
    if (!acc) return;
    const usedCount = (db.ownerTransactions || []).filter(t => t.fromAccountId === id || t.toAccountId === id).length;
    if (usedCount > 0) {
      alert(`Không thể xóa tài khoản "${acc.name}" vì đang có ${usedCount} giao dịch liên kết. Hãy sửa tên hoặc chuyển giao dịch trước.`);
      return;
    }
    if (!confirm(`Xóa tài khoản "${acc.name}"?`)) return;
    saveAutoSnapshot(`Trước khi xóa tài khoản ${acc.name}`, true);
    markDeletedId(id);
    db.ownerAccounts = (db.ownerAccounts || []).filter(x => x.id !== id);
    addAuditLog('Xóa tài khoản', acc.name, 'Đã xóa tài khoản khỏi Tài chính cá nhân');
    persist();
    closeModal();
    render();
    toast(`Đã xóa tài khoản "${acc.name}"`);
  }

  function exportHistoryCsv() {
    ensureOwnerCollections(db);
    const rows = [
      ['Ngày', 'Loại giao dịch', 'Tài khoản nguồn', 'Tài khoản đích', 'Nội dung', 'Số tiền (₫)', 'Ghi chú']
    ];
    (db.ownerTransactions || []).forEach(tx => {
      const meta = getTxTypeMeta(tx.type);
      rows.push([
        tx.date || '', meta.label, getAccountName(tx.fromAccountId), getAccountName(tx.toAccountId),
        tx.title || '', Math.round(parseNum(tx.amount)), tx.note || ''
      ]);
    });
    const csv = '\uFEFF' + rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `dairycow-tai-chinh-ca-nhan-${dateKey()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 500);
    toast('📊 Đã xuất file Excel (.csv) Lịch sử Tài chính cá nhân');
  }

  function setTab(tab) {
    ownerTab = tab;
    ownerSearch = '';
    render();
  }

  function jumpHistoryFilter(txType) {
    ownerTab = 'history';
    ownerTxFilter = txType;
    ownerSearch = '';
    render();
  }

  function setPeriodMode(mode, opts = {}) {
    ownerPeriodMode = mode;
    if (!opts.skipRender) render();
  }

  function setDateVal(which, v) {
    if (which === 'day') ownerDate = v;
    else if (which === 'month') ownerMonth = v;
    else if (which === 'from') ownerFromDate = v;
    else if (which === 'to') ownerToDate = v;
    render();
  }

  function setTxFilter(val) {
    ownerTxFilter = val;
    render();
  }

  function setAccountFilter(val) {
    ownerAccountFilter = val;
    render();
  }

  function setOrderStatusFilter(val) {
    ownerOrderStatusFilter = val;
    render();
  }

  function handleSearch(valStr) {
    ownerSearch = String(valStr || '');
    const area = document.getElementById('ownerTableArea');
    const countEl = document.getElementById('ownerResultCount');
    if (!area) { render(); return; }
    if (ownerTab === 'orders') {
      const data = getPersonalOrdersTableData();
      area.innerHTML = data.tableHtml;
      if (countEl) countEl.textContent = `${data.filteredCount} / ${data.totalCount} đơn`;
    } else if (ownerTab === 'history') {
      const data = getHistoryTableData();
      area.innerHTML = data.tableHtml;
      if (countEl) countEl.textContent = `${data.filteredCount} / ${data.totalCount} giao dịch`;
    }
  }

  function installRouteGuard() {
    if (typeof global.render !== 'function' || global.render._ownerFinanceGuarded) return;
    const baseRender = global.render;
    const guardedRender = function () {
      const res = baseRender.apply(this, arguments);
      const activeView = typeof view !== 'undefined' ? view : global.view;
      if (activeView === 'ownerfinance') {
        const contentEl = document.getElementById('content');
        if (contentEl && !String(contentEl.innerHTML || '').includes('data-owner-finance-root="1"')) {
          const titleEl = document.getElementById('pageTitle');
          const descEl = document.getElementById('pageDesc');
          const bcEl = document.getElementById('breadcrumbCurrent');
          const actionsEl = document.getElementById('pageActions');
          if (titleEl) titleEl.textContent = 'Quản lý Tài chính Cá nhân & Vốn Chủ Sở Hữu';
          if (descEl) descEl.textContent = 'Tách biệt tiền kinh doanh và tiền cá nhân · Theo dõi bổ sung vốn, rút tiền, chi tiêu riêng, đơn hàng cá nhân và chuyển khoản nội bộ.';
          if (bcEl) bcEl.textContent = 'Tài chính cá nhân';
          if (actionsEl) {
            actionsEl.innerHTML = `
              <button type="button" class="btn" onclick="OwnerFinance.openNewAccount()">🏦 Tài khoản</button>
              <button type="button" class="btn" onclick="OwnerFinance.openNewPersonalOrder()">＋ Đơn hàng cá nhân</button>
              <button id="addBtn" type="button" class="btn primary" onclick="OwnerFinance.openNewTx('capital_in')">＋ Ghi giao dịch cá nhân</button>
            `;
          }
          contentEl.innerHTML = renderPage();
        }
      }
      return res;
    };
    guardedRender._ownerFinanceGuarded = true;
    global.render = guardedRender;
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', installRouteGuard);
  }
  if (typeof setTimeout === 'function') {
    setTimeout(installRouteGuard, 0);
  }

  global.OwnerFinance = {
    OWNER_TX_TYPES,
    PERSONAL_ORDER_PAY_STATUSES,
    defaultOwnerAccounts,
    resolveOwnerAccounts,
    ensureOwnerCollections,
    calcPersonalOrderTotals,
    calcOwnerAccountBalances,
    calcOwnerFinanceSummary,
    renderPage,
    renderModalFields,
    updateModalPreview,
    saveModalRecord,
    openNewTx,
    editTx,
    openNewPersonalOrder,
    editPersonalOrder,
    openNewAccount,
    editAccount,
    markPersonalOrderPaid,
    deleteTx,
    deletePersonalOrder,
    deleteAccount,
    onTxTypeChange,
    syncPersonalOrderVnd,
    handleReceiptFile,
    onReceiptUrlInput,
    clearReceiptImage,
    previewReceipt,
    exportHistoryCsv,
    setTab,
    jumpHistoryFilter,
    setPeriodMode,
    setDateVal,
    setTxFilter,
    setAccountFilter,
    setOrderStatusFilter,
    handleSearch,
    installRouteGuard
  };
})(typeof window !== 'undefined' ? window : globalThis);
