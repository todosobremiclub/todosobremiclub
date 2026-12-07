// public/js/finanzas.js
// "Finanzas": un solo botón del menú que reúne Ingresos (sections/pagos.html)
// y Gastos (sections/gastos.html) en pestañas. No toca la lógica de pagos.js ni
// gastos.js: cada pestaña carga su sección tal cual y llama a su init.
(() => {
  const KEY = 'tsmcFinanzasTab';
  let seq = 0; // evita que una carga lenta pise a otra si se cambia rápido de pestaña

  function tabInicial() {
    const pendiente = window.__finTabPendiente;
    window.__finTabPendiente = null;
    if (pendiente === 'gastos' || pendiente === 'pagos') return pendiente;
    try {
      const g = localStorage.getItem(KEY);
      if (g === 'gastos' || g === 'pagos') return g;
    } catch (_) {}
    return 'pagos';
  }

  async function abrirTab(tab) {
    tab = tab === 'gastos' ? 'gastos' : 'pagos';
    const cont = document.getElementById('finanzasContenido');
    if (!cont) return;
    const mi = ++seq;

    document.querySelectorAll('[data-fin-tab]').forEach((b) => {
      const on = b.dataset.finTab === tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
    cont.dataset.fin = tab;
    try { localStorage.setItem(KEY, tab); } catch (_) {}

    // El guard de escritura de club.js decide según la sección actual:
    // adentro de cada pestaña vale la sección real (pagos / gastos).
    window.currentSection = tab;

    const perms = window.__clubPerms;
    if (perms && !perms.canAccess(tab)) {
      cont.innerHTML = '<div class="muted">⛔ No tenés permiso para acceder a esta sección.</div>';
      return;
    }

    cont.innerHTML = '<div class="muted">Cargando…</div>';
    try {
      const res = await fetch(`/sections/${tab}.html?v=20261125-2`);
      if (!res.ok) throw new Error('No se pudo cargar la sección');
      const html = await res.text();
      if (mi !== seq) return;
      cont.innerHTML = html;

      if (tab === 'pagos' && window.initPagosSection) await window.initPagosSection();
      if (tab === 'gastos' && window.initGastosSection) await window.initGastosSection();
    } catch (e) {
      if (mi === seq) cont.innerHTML = `<pre>Error: ${e.message}</pre>`;
    }
  }

  async function initFinanzasSection() {
    const wrap = document.querySelector('.fin-tabs');
    if (!wrap) return;
    wrap.querySelectorAll('[data-fin-tab]').forEach((b) => {
      b.addEventListener('click', () => abrirTab(b.dataset.finTab));
      b.addEventListener('keydown', (ev) => {
        if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
        const otra = b.dataset.finTab === 'pagos' ? 'gastos' : 'pagos';
        abrirTab(otra);
        wrap.querySelector(`[data-fin-tab="${otra}"]`)?.focus();
      });
    });
    await abrirTab(tabInicial());
  }

  // Acceso directo desde otras pantallas (ej: doble click en el ícono de pago de Socios)
  async function irAFinanzas(tab) {
    window.__finTabPendiente = tab === 'gastos' ? 'gastos' : 'pagos';
    document.querySelectorAll('[data-section]').forEach((b) => b.classList.remove('active'));
    document.querySelector('[data-section="finanzas"]')?.classList.add('active');
    await window.loadSection('finanzas');
  }

  window.initFinanzasSection = initFinanzasSection;
  window.irAFinanzas = irAFinanzas;
})();
