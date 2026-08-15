(function () {
  'use strict';

  const calcBtn = document.getElementById('calcBtn');
  const statusEl = document.getElementById('status');
  const resultCard = document.getElementById('resultCard');
  const resultXirr = document.getElementById('resultXirr');
  const resultSubtitle = document.getElementById('resultSubtitle');

  function setStatus(text, type) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (type ? ` __${type}` : '');
  }

  function formatINR(amount) {
    return '₹' + Number(amount).toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  }

  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
  }

  async function ensureContentScriptLoaded(tabId) {
    // Check whether the content script has already exposed its globals.
    const [{ result: alreadyLoaded } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => typeof window.__xirrCalculate === 'function'
    });

    if (!alreadyLoaded) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
    }
  }

  async function runCalculation() {
    calcBtn.disabled = true;
    resultCard.classList.remove('__visible');
    setStatus('Calculating…');

    try {
      const tab = await getActiveTab();
      if (!tab || !tab.id) throw new Error('No active tab found.');

      await ensureContentScriptLoaded(tab.id);

      const [{ result } = {}] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.__xirrCalculate()
      });

      if (!result || result.error) {
        setStatus(result && result.error ? result.error : 'Something went wrong.', 'error');
        calcBtn.disabled = false;
        return;
      }

      const { xirr, txCount, currentValue } = result;
      const isPositive = xirr >= 0;
      const pctStr = (isPositive ? '+' : '') + (xirr * 100).toFixed(2) + '%';

      resultXirr.textContent = pctStr;
      resultXirr.className = 'result-xirr ' + (isPositive ? '__positive' : '__negative');
      resultSubtitle.textContent = `${txCount} transaction${txCount === 1 ? '' : 's'} · Current value ${formatINR(currentValue || 0)}`;
      resultCard.classList.add('__visible');

      setStatus('Done!', 'success');

      // Trigger the party animation on the page itself.
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (rate) => window.__triggerParty(rate),
        args: [xirr]
      });
    } catch (err) {
      setStatus(err && err.message ? err.message : 'Something went wrong.', 'error');
    } finally {
      calcBtn.disabled = false;
    }
  }

  calcBtn.addEventListener('click', runCalculation);
})();
