(function () {
  'use strict';

  if (window.__xirrExtensionLoaded) return;
  window.__xirrExtensionLoaded = true;

  // ---------------------------------------------------------------------
  // Selectors
  // ---------------------------------------------------------------------
  const SEL = {
    container: '.b-transactions-desktop',
    titleRow: '.b-transactions-desktop__title',
    item: '.b-transactions-desktop__item',
    dateCell: '.b-transactions-desktop__item__date-section__date',
    amountValue: '.b-transactions-desktop__item__amount__value',
    unitsCell: '.b-transactions-desktop__item__date-section__info__units',
    navCell: '.b-transactions-desktop__item__date-section__info__nav',
    currentNav: '#app .b-fund-detail-desktop__subtext__nav__value'
  };

  // ---------------------------------------------------------------------
  // Shared utilities
  // ---------------------------------------------------------------------
  function parseKuveraDate(str) {
    if (!str) return null;
    const cleaned = str.trim().replace(/(\d+)(st|nd|rd|th)/i, '$1');
    const parts = cleaned.split(/\s+/);
    if (parts.length < 3) return null;
    const day = parseInt(parts[0], 10);
    const monthMap = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    const monKey = parts[1].slice(0, 3).toLowerCase();
    const month = monthMap[monKey];
    const year = parseInt(parts[2], 10);
    if (isNaN(day) || month === undefined || isNaN(year)) return null;
    const d = new Date(year, month, day);
    if (isNaN(d.getTime())) return null;
    return d;
  }

  function parseAmount(str) {
    if (str === null || str === undefined) return 0;
    const cleaned = String(str).replace(/₹/g, '').replace(/,/g, '').replace(/\u00a0/g, '').trim();
    if (cleaned === '' || cleaned === '-') return 0;
    const f = parseFloat(cleaned);
    return isNaN(f) ? 0 : f;
  }

  function debounce(fn, wait) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), wait);
    };
  }

  // ---------------------------------------------------------------------
  // XIRR core (Newton-Raphson)
  // ---------------------------------------------------------------------
  function computeXIRR(cashflows) {
    const t0 = cashflows[0].date.getTime();
    const MS_PER_YEAR = 1000 * 60 * 60 * 24 * 365;
    const times = cashflows.map((cf) => (cf.date.getTime() - t0) / MS_PER_YEAR);
    const amounts = cashflows.map((cf) => cf.amount);

    function xnpv(rate) {
      let sum = 0;
      for (let i = 0; i < amounts.length; i++) {
        sum += amounts[i] / Math.pow(1 + rate, times[i]);
      }
      return sum;
    }

    function xnpvDerivative(rate) {
      let sum = 0;
      for (let i = 0; i < amounts.length; i++) {
        if (times[i] === 0) continue;
        sum += (-times[i] * amounts[i]) / Math.pow(1 + rate, times[i] + 1);
      }
      return sum;
    }

    const guesses = [0.1, 0.5, -0.1, 1.5, -0.5];
    for (const guess of guesses) {
      let rate = guess;
      let converged = false;
      for (let iter = 0; iter < 2000; iter++) {
        const f = xnpv(rate);
        const fPrime = xnpvDerivative(rate);
        if (!isFinite(f) || !isFinite(fPrime) || Math.abs(fPrime) < 1e-12) break;
        let newRate = rate - f / fPrime;
        if (!isFinite(newRate)) break;
        if (newRate <= -0.999999) newRate = -0.999999 + 1e-6;
        if (Math.abs(newRate - rate) < 1e-8) {
          rate = newRate;
          converged = true;
          break;
        }
        rate = newRate;
      }
      if (converged && isFinite(rate)) return rate;
    }
    throw new Error('XIRR did not converge');
  }

  // ---------------------------------------------------------------------
  // Scraping — primary Kuvera-specific scraper
  // ---------------------------------------------------------------------
  function scrapeTransactions() {
    const rows = Array.from(document.querySelectorAll(SEL.item));
    if (!rows.length) return null;

    const cashflows = [];
    let totalUnits = 0;
    let txCount = 0;

    for (const row of rows) {
      const dateEl = row.querySelector(SEL.dateCell);
      const amountEls = row.querySelectorAll(SEL.amountValue);
      const unitsEl = row.querySelector(SEL.unitsCell);

      const date = parseKuveraDate(dateEl ? dateEl.textContent : '');
      if (!date) continue;

      const invested = amountEls[0] ? parseAmount(amountEls[0].textContent) : 0;
      const redeemed = amountEls[1] ? parseAmount(amountEls[1].textContent) : 0;
      const units = unitsEl ? parseAmount(unitsEl.textContent) : 0;

      if (invested > 0) {
        cashflows.push({ date, amount: -invested });
        totalUnits += units;
        txCount++;
      } else if (redeemed > 0) {
        cashflows.push({ date, amount: redeemed });
        totalUnits -= units;
        txCount++;
      }
    }

    if (!cashflows.length) return null;

    const navEl = document.querySelector(SEL.currentNav);
    const currentNAV = navEl ? parseAmount(navEl.textContent) : null;

    let currentValue = 0;
    if (totalUnits > 0 && currentNAV) {
      currentValue = totalUnits * currentNAV;
      cashflows.push({ date: new Date(), amount: currentValue });
    }

    cashflows.sort((a, b) => a.date - b.date);

    const hasNeg = cashflows.some((cf) => cf.amount < 0);
    const hasPos = cashflows.some((cf) => cf.amount > 0);
    if (!hasNeg || !hasPos) return null;

    return { cashflows, txCount, currentValue, currentNAV, totalUnits };
  }

  // ---------------------------------------------------------------------
  // Fallback — generic <table> scraper (keyword header matching)
  // ---------------------------------------------------------------------
  function scrapeGenericTable() {
    const tables = Array.from(document.querySelectorAll('table'));
    for (const table of tables) {
      const headerCells = Array.from(
        table.querySelectorAll('thead th, tr:first-child th, tr:first-child td')
      ).map((el) => el.textContent.trim().toLowerCase());
      if (!headerCells.length) continue;

      const findIdx = (kw) => headerCells.findIndex((h) => h.includes(kw));
      const dateIdx = findIdx('date');
      const investIdx = findIdx('invest');
      const redeemIdx = findIdx('redeem');
      const unitIdx = findIdx('unit');
      const navIdx = findIdx('nav');

      if (dateIdx === -1 || (investIdx === -1 && redeemIdx === -1)) continue;

      const bodyRows = Array.from(table.querySelectorAll('tbody tr'));
      if (!bodyRows.length) continue;

      const cashflows = [];
      let totalUnits = 0;
      let txCount = 0;

      for (const row of bodyRows) {
        const cells = Array.from(row.querySelectorAll('td'));
        if (!cells.length) continue;
        const date = parseKuveraDate(cells[dateIdx] ? cells[dateIdx].textContent : '');
        if (!date) continue;
        const invested = investIdx !== -1 && cells[investIdx] ? parseAmount(cells[investIdx].textContent) : 0;
        const redeemed = redeemIdx !== -1 && cells[redeemIdx] ? parseAmount(cells[redeemIdx].textContent) : 0;
        const units = unitIdx !== -1 && cells[unitIdx] ? parseAmount(cells[unitIdx].textContent) : 0;

        if (invested > 0) {
          cashflows.push({ date, amount: -invested });
          totalUnits += units;
          txCount++;
        } else if (redeemed > 0) {
          cashflows.push({ date, amount: redeemed });
          totalUnits -= units;
          txCount++;
        }
      }

      if (!cashflows.length) continue;

      let currentNAV = null;
      if (navIdx !== -1) {
        const navCells = bodyRows.map((r) => r.querySelectorAll('td')[navIdx]).filter(Boolean);
        if (navCells.length) currentNAV = parseAmount(navCells[navCells.length - 1].textContent);
      }
      if (!currentNAV) {
        const navEl = document.querySelector(SEL.currentNav);
        currentNAV = navEl ? parseAmount(navEl.textContent) : null;
      }

      let currentValue = 0;
      if (totalUnits > 0 && currentNAV) {
        currentValue = totalUnits * currentNAV;
        cashflows.push({ date: new Date(), amount: currentValue });
      }

      cashflows.sort((a, b) => a.date - b.date);
      const hasNeg = cashflows.some((cf) => cf.amount < 0);
      const hasPos = cashflows.some((cf) => cf.amount > 0);
      if (!hasNeg || !hasPos) continue;

      return { cashflows, txCount, currentValue, currentNAV, totalUnits };
    }
    return null;
  }

  function runXIRRCalculation() {
    let scraped = scrapeTransactions();
    if (!scraped) scraped = scrapeGenericTable();
    if (!scraped) {
      return { error: 'Could not find any transactions on this page.' };
    }
    try {
      const rate = computeXIRR(scraped.cashflows);
      return {
        xirr: rate,
        txCount: scraped.txCount,
        currentValue: scraped.currentValue,
        currentNAV: scraped.currentNAV,
        totalUnits: scraped.totalUnits
      };
    } catch (e) {
      return { error: 'XIRR calculation did not converge. Please check the transaction data.' };
    }
  }

  // ---------------------------------------------------------------------
  // Styles (injected once)
  // ---------------------------------------------------------------------
  function injectStyles() {
    if (document.getElementById('__xirr-styles')) return;
    const style = document.createElement('style');
    style.id = '__xirr-styles';
    style.textContent = `
      .__xirr-fab {
        position: fixed;
        bottom: 28px;
        left: 28px;
        z-index: 2147483646;
        background: linear-gradient(135deg, #7c3aed, #ec4899);
        color: #fff;
        font-weight: 700;
        font-size: 14px;
        border: none;
        border-radius: 50px;
        padding: 12px 20px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        box-shadow: 0 8px 24px rgba(124, 58, 237, 0.45);
        transition: transform 0.15s ease, box-shadow 0.15s ease, opacity 0.15s ease;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      .__xirr-fab:hover { transform: translateY(-2px); box-shadow: 0 12px 30px rgba(124, 58, 237, 0.55); }
      .__xirr-fab:active { transform: translateY(0); opacity: 0.85; }
      .__xirr-fab.__xirr-calculating { pointer-events: none; opacity: 0.7; }

      .__xirr-toast {
        position: fixed;
        bottom: 80px;
        left: 28px;
        z-index: 2147483646;
        background: #161221;
        border: 1px solid;
        border-radius: 10px;
        padding: 10px 14px;
        font-size: 12px;
        max-width: 280px;
        box-shadow: 0 8px 20px rgba(0,0,0,0.35);
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      .__xirr-toast.__error { border-color: #f87171; color: #f87171; }
      .__xirr-toast.__success { border-color: #34d399; color: #34d399; }

      .__xirr-overlay {
        position: fixed;
        inset: 0;
        background: rgba(0,0,0,0.75);
        backdrop-filter: blur(6px);
        -webkit-backdrop-filter: blur(6px);
        z-index: 2147483647;
        display: flex;
        align-items: center;
        justify-content: center;
        opacity: 0;
        transition: opacity 0.3s ease;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      .__xirr-overlay.__show { opacity: 1; }

      .__xirr-card {
        position: relative;
        background: linear-gradient(160deg, #1e1b4b, #0f172a);
        border-radius: 24px;
        padding: 48px 56px;
        text-align: center;
        border: 2px solid;
        transform: scale(0.7);
        transition: transform 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .__xirr-overlay.__show .__xirr-card { transform: scale(1); }
      .__xirr-card.__positive { border-color: #34d399; }
      .__xirr-card.__negative { border-color: #f87171; }

      .__xirr-emoji {
        font-size: 64px;
        display: block;
        animation: __xirr-spin-in 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      @keyframes __xirr-spin-in {
        from { transform: rotate(-180deg) scale(0); opacity: 0; }
        to { transform: rotate(0deg) scale(1); opacity: 1; }
      }

      .__xirr-label { font-size: 12px; letter-spacing: 2px; text-transform: uppercase; color: #9ca3af; margin-top: 14px; }
      .__xirr-value { font-size: 72px; font-weight: 900; margin: 8px 0; }
      .__xirr-value.__positive { color: #34d399; }
      .__xirr-value.__negative { color: #f87171; }
      .__xirr-subtitle { color: #9ca3af; font-size: 13px; margin-bottom: 8px; }

      .__xirr-close {
        margin-top: 24px;
        background: rgba(255,255,255,0.08);
        color: #e5e7eb;
        border: 1px solid rgba(255,255,255,0.18);
        border-radius: 50px;
        padding: 8px 20px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .__xirr-close:hover { background: rgba(255,255,255,0.16); }

      .__holdings-toolbar { display: flex; justify-content: flex-end; padding: 8px 4px; }
      .__holdings-toggle {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border-radius: 50px;
        background: transparent;
        border: 1.5px solid #d1d5db;
        color: #6b7280;
        font-size: 12px;
        font-weight: 700;
        padding: 6px 14px;
        cursor: pointer;
        transition: border-color 0.18s ease, color 0.18s ease, background-color 0.18s ease;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      .__holdings-toggle:hover:not(.__on) { border-color: #22c55e; color: #15803d; background: rgba(34,197,94,0.06); }
      .__holdings-toggle.__on { border-color: #22c55e; color: #15803d; background: rgba(34,197,94,0.08); }

      .b-transactions-desktop__item.__holdings-holding { border-left: 3px solid #22c55e; background: rgba(34,197,94,0.06); }
      .b-transactions-desktop__item.__holdings-partial { border-left: 3px solid #f59e0b; background: rgba(245,158,11,0.06); }
      .b-transactions-desktop__item.__holdings-sold { opacity: 0.38; filter: grayscale(30%); }
      .b-transactions-desktop__item.__holdings-redemption { opacity: 0.38; filter: grayscale(30%); }

      .__holdings-badge {
        display: inline-flex;
        border-radius: 100px;
        font-size: 11px;
        font-weight: 700;
        white-space: nowrap;
        padding: 2px 8px;
        margin-left: 6px;
      }
      .__holdings-badge.__green { background: rgba(34,197,94,0.15); border: 1px solid #22c55e; color: #15803d; }
      .__holdings-badge.__amber { background: rgba(245,158,11,0.15); border: 1px solid #f59e0b; color: #b45309; }
      .__holdings-badge.__grey { background: rgba(107,114,128,0.12); border: 1px solid #9ca3af; color: #6b7280; }
    `;
    document.documentElement.appendChild(style);
  }

  // ---------------------------------------------------------------------
  // Toast
  // ---------------------------------------------------------------------
  function showToast(message, type) {
    const existing = document.querySelector('.__xirr-toast');
    if (existing) existing.remove();
    const toast = document.createElement('div');
    toast.className = `__xirr-toast __${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 4000);
  }

  // ---------------------------------------------------------------------
  // FAB
  // ---------------------------------------------------------------------
  let fabEl = null;

  function setFabContent(calculating) {
    if (!fabEl) return;
    fabEl.innerHTML = calculating
      ? '⏳ <span class="__xirr-fab-label">Calculating…</span>'
      : '🚀 <span class="__xirr-fab-label">XIRR</span>';
  }

  function createFAB() {
    const existing = document.querySelector('.__xirr-fab');
    if (existing) {
      fabEl = existing;
      return;
    }
    const btn = document.createElement('button');
    btn.className = '__xirr-fab';
    btn.type = 'button';
    fabEl = btn;
    setFabContent(false);
    btn.addEventListener('click', handleFabClick);
    document.body.appendChild(btn);
  }

  function handleFabClick() {
    if (!fabEl || fabEl.classList.contains('__xirr-calculating')) return;
    fabEl.classList.add('__xirr-calculating');
    setFabContent(true);
    setTimeout(() => {
      const result = runXIRRCalculation();
      fabEl.classList.remove('__xirr-calculating');
      setFabContent(false);
      if (result.error) {
        showToast(result.error, 'error');
      } else {
        triggerParty(result.xirr);
      }
    }, 30);
  }

  // ---------------------------------------------------------------------
  // Party overlay + confetti
  // ---------------------------------------------------------------------
  let overlayCloseTimer = null;

  function triggerParty(xirrRate) {
    const prior = document.querySelector('.__xirr-overlay');
    if (prior) prior.remove();
    if (overlayCloseTimer) clearTimeout(overlayCloseTimer);

    const isPositive = xirrRate >= 0;
    const pct = xirrRate * 100;
    const pctStr = (isPositive ? '+' : '') + pct.toFixed(2) + '%';

    const overlay = document.createElement('div');
    overlay.className = '__xirr-overlay';

    const canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.pointerEvents = 'none';
    overlay.appendChild(canvas);

    const card = document.createElement('div');
    card.className = `__xirr-card ${isPositive ? '__positive' : '__negative'}`;
    card.innerHTML = `
      <span class="__xirr-emoji">${isPositive ? '🎉' : '😬'}</span>
      <div class="__xirr-label">YOUR XIRR</div>
      <div class="__xirr-value ${isPositive ? '__positive' : '__negative'}">${pctStr}</div>
      <div class="__xirr-subtitle">per annum (annualised return)</div>
      <button type="button" class="__xirr-close">✕ Close</button>
    `;
    overlay.appendChild(card);
    document.body.appendChild(overlay);

    function resizeCanvas() {
      canvas.width = overlay.clientWidth;
      canvas.height = overlay.clientHeight;
    }
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);

    requestAnimationFrame(() => overlay.classList.add('__show'));

    const closeFn = () => closeParty(overlay, resizeCanvas);
    card.querySelector('.__xirr-close').addEventListener('click', closeFn);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeFn();
    });

    overlayCloseTimer = setTimeout(closeFn, 15000);

    startConfetti(canvas, isPositive);
  }

  function closeParty(overlay, resizeHandler) {
    overlay.classList.remove('__show');
    setTimeout(() => {
      if (overlay.parentNode) overlay.remove();
      if (resizeHandler) window.removeEventListener('resize', resizeHandler);
    }, 300);
  }

  function startConfetti(canvas, isPositive) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const greenPalette = ['#34d399', '#6ee7b7', '#a78bfa', '#f472b6', '#fbbf24', '#60a5fa', '#f9a8d4'];
    const redPalette = ['#f87171', '#fb923c', '#fbbf24', '#facc15', '#a78bfa'];
    const palette = isPositive ? greenPalette : redPalette;
    const shapes = ['rect', 'circle', 'star'];

    const particles = [];
    for (let i = 0; i < 180; i++) {
      particles.push({
        x: w * (0.3 + Math.random() * 0.4),
        y: h * (0.4 + Math.random() * 0.2),
        vx: Math.random() * 18 - 9,
        vy: -(8 + Math.random() * 20),
        rot: Math.random() * Math.PI * 2,
        rotV: Math.random() * 0.3 - 0.15,
        size: 5 + Math.random() * 10,
        gravity: 0.6 + Math.random() * 0.3,
        shape: shapes[Math.floor(Math.random() * shapes.length)],
        color: palette[Math.floor(Math.random() * palette.length)],
        alpha: 1
      });
    }

    function drawStar(cx, cy, size) {
      ctx.beginPath();
      const spikes = 5;
      const outerR = size;
      const innerR = size * 0.5;
      let rotAngle = (Math.PI / 2) * 3;
      const step = Math.PI / spikes;
      ctx.moveTo(cx + Math.cos(rotAngle) * outerR, cy + Math.sin(rotAngle) * outerR);
      for (let i = 0; i < spikes; i++) {
        rotAngle += step;
        ctx.lineTo(cx + Math.cos(rotAngle) * innerR, cy + Math.sin(rotAngle) * innerR);
        rotAngle += step;
        ctx.lineTo(cx + Math.cos(rotAngle) * outerR, cy + Math.sin(rotAngle) * outerR);
      }
      ctx.closePath();
    }

    let frame = 0;
    function tick() {
      frame++;
      if (!document.body.contains(canvas)) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let anyAlive = false;
      for (const p of particles) {
        if (p.alpha <= 0) continue;
        p.vy += p.gravity;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.rotV;
        if (frame > 60) p.alpha -= 0.012;
        if (p.alpha < 0) p.alpha = 0;
        if (p.alpha > 0) anyAlive = true;

        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        if (p.shape === 'rect') {
          ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        } else if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          drawStar(0, 0, p.size / 2);
          ctx.fill();
        }
        ctx.restore();
      }
      if (anyAlive) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------------
  // Holdings View Highlighter
  // ---------------------------------------------------------------------
  let holdingsActive = false;

  function holdingsIconSVG(on) {
    return on
      ? '<svg width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="#22c55e"/></svg>'
      : '<svg width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="none" stroke="#6b7280" stroke-width="1.5"/></svg>';
  }

  function injectHoldingsToggle() {
    const container = document.querySelector(SEL.container);
    if (!container) return;

    if (container.querySelector('.__holdings-toolbar')) {
      if (holdingsActive) applyHoldingsHighlight();
      return;
    }

    const titleRow = container.querySelector(SEL.titleRow);
    if (!titleRow) return;

    const toolbar = document.createElement('div');
    toolbar.className = '__holdings-toolbar';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = '__holdings-toggle' + (holdingsActive ? ' __on' : '');
    btn.innerHTML = `${holdingsIconSVG(holdingsActive)}<span>Holdings View</span>`;

    btn.addEventListener('click', () => {
      holdingsActive = !holdingsActive;
      btn.classList.toggle('__on', holdingsActive);
      btn.innerHTML = `${holdingsIconSVG(holdingsActive)}<span>Holdings View</span>`;
      if (holdingsActive) applyHoldingsHighlight();
      else clearHoldingsHighlight();
    });

    toolbar.appendChild(btn);
    container.insertBefore(toolbar, titleRow);

    if (holdingsActive) applyHoldingsHighlight();
  }

  function computeHoldingsStatus() {
    const rows = Array.from(document.querySelectorAll(SEL.item));
    const parsed = rows
      .map((row, idx) => {
        const dateEl = row.querySelector(SEL.dateCell);
        const amountEls = row.querySelectorAll(SEL.amountValue);
        const unitsEl = row.querySelector(SEL.unitsCell);
        const date = parseKuveraDate(dateEl ? dateEl.textContent : '');
        const invested = amountEls[0] ? parseAmount(amountEls[0].textContent) : 0;
        const units = unitsEl ? parseAmount(unitsEl.textContent) : 0;
        const type = invested > 0 ? 'buy' : 'sell';
        return { idx, row, date, type, units };
      })
      .filter((r) => r.date);

    // Chronological, oldest first. Same-date: buy before sell.
    // Same type + same date: higher DOM index (earlier-listed in newest-first display) first.
    parsed.sort((a, b) => {
      if (a.date.getTime() !== b.date.getTime()) return a.date - b.date;
      if (a.type !== b.type) return a.type === 'buy' ? -1 : 1;
      return b.idx - a.idx;
    });

    const queue = [];
    const status = {};
    const EPS = 0.0001;

    for (const item of parsed) {
      if (item.type === 'buy') {
        const lot = { idx: item.idx, remaining: item.units };
        queue.push(lot);
        status[item.idx] = { status: 'holding', remaining: item.units };
      } else {
        status[item.idx] = { status: 'redemption' };
        let toSell = item.units;
        while (toSell > EPS && queue.length) {
          const lot = queue[0];
          if (lot.remaining <= toSell + EPS) {
            toSell -= lot.remaining;
            status[lot.idx] = { status: 'sold', remaining: 0 };
            queue.shift();
          } else {
            lot.remaining -= toSell;
            status[lot.idx] = { status: 'partial', remaining: lot.remaining };
            toSell = 0;
          }
        }
      }
    }

    return { parsed, status };
  }

  function applyHoldingsHighlight() {
    clearHoldingsHighlight();
    const { parsed, status } = computeHoldingsStatus();

    for (const item of parsed) {
      const st = status[item.idx];
      if (!st) continue;
      const row = item.row;
      const dateCell = row.querySelector(SEL.dateCell);

      let cls, badgeText, badgeColor;
      if (st.status === 'holding') {
        cls = '__holdings-holding';
        badgeText = 'Holding';
        badgeColor = '__green';
      } else if (st.status === 'partial') {
        cls = '__holdings-partial';
        badgeText = `${st.remaining.toFixed(3)} units held`;
        badgeColor = '__amber';
      } else if (st.status === 'sold') {
        cls = '__holdings-sold';
        badgeText = 'Fully Sold';
        badgeColor = '__grey';
      } else {
        cls = '__holdings-redemption';
        badgeText = 'Redemption';
        badgeColor = '__grey';
      }

      row.classList.add(cls);
      if (dateCell) {
        const badge = document.createElement('span');
        badge.className = `__holdings-badge ${badgeColor}`;
        badge.textContent = badgeText;
        dateCell.appendChild(badge);
      }
    }
  }

  function clearHoldingsHighlight() {
    document.querySelectorAll(SEL.item).forEach((row) => {
      row.classList.remove('__holdings-holding', '__holdings-partial', '__holdings-sold', '__holdings-redemption');
    });
    document.querySelectorAll('.__holdings-badge').forEach((b) => b.remove());
  }

  // ---------------------------------------------------------------------
  // Injection + SPA navigation handling
  // ---------------------------------------------------------------------
  function injectFAB() {
    injectStyles();
    createFAB();
  }

  const debouncedDeepHandler = debounce(() => {
    injectHoldingsToggle();
  }, 120);

  function initObservers() {
    // Shallow observer: fires when <body> itself is swapped on top-level SPA nav.
    // Used only to re-inject the XIRR FAB.
    const shallowObserver = new MutationObserver(() => {
      injectFAB();
    });
    shallowObserver.observe(document.documentElement, { childList: true, subtree: false });

    // Deep observer: fires when Vue renders/re-renders content anywhere in the DOM.
    // Used to re-inject the holdings toggle and re-apply highlights. Debounced at 120ms.
    const deepObserver = new MutationObserver(() => {
      debouncedDeepHandler();
    });
    deepObserver.observe(document.body, { childList: true, subtree: true });
  }

  function init() {
    injectStyles();
    injectFAB();
    injectHoldingsToggle();
    initObservers();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // ---------------------------------------------------------------------
  // Exposed globals for the popup
  // ---------------------------------------------------------------------
  window.__xirrCalculate = function () {
    return runXIRRCalculation();
  };

  window.__triggerParty = function (xirrRate) {
    triggerParty(xirrRate);
  };
})();
