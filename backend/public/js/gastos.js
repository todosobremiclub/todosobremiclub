// public/js/gastos.js
(() => {
  const $ = (id) => document.getElementById(id);

  // =============================
  // Auth / helpers (TOKEN)
  // =============================
  function getToken() {
    const t = localStorage.getItem('token');
    if (!t) {
      alert('Tu sesión expiró. Iniciá sesión nuevamente.');
      window.location.href = '/admin.html';
      throw new Error('No token');
    }
    return t;
  }

  function getActiveClubId() {
    const c = localStorage.getItem('activeClubId');
    if (!c) {
      alert('No hay club activo seleccionado.');
      window.location.href = '/club.html';
      throw new Error('No activeClubId');
    }
    return c;
  }

  async function fetchAuth(url, options = {}) {
    const headers = options.headers || {};
    headers['Authorization'] = 'Bearer ' + getToken();
    if (options.json) headers['Content-Type'] = 'application/json';

    const { json, ...rest } = options;

    const res = await fetch(url, { ...rest, headers });

    if (res.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('activeClubId');
      alert('Sesión inválida o expirada.');
      window.location.href = '/admin.html';
      throw new Error('401');
    }
    return res;
  }

  async function safeJson(res) {
    const text = await res.text();
    try { return JSON.parse(text); }
    catch { return { ok: false, error: text }; }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  // =============================
  // Formato / helpers UI
  // =============================
  const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

  // ✅ NUEVO: selector de año (mismo patrón que Ingresos/Pagos: últimos 6 años)
  let selectedAnio = new Date().getFullYear();

  // ✅ NUEVO: cache de tipos de gasto (con su monto habitual opcional), para
  // autocompletar el campo Monto al elegir un tipo en "Registrar gasto".
  let tiposGastoCache = [];

  function fillAniosGastos() {
    const sel = $('gastosAnioSelect');
    if (!sel) return;

    const current = new Date().getFullYear();
    sel.innerHTML = '';

    for (let y = current; y >= current - 5; y--) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      sel.appendChild(opt);
    }

    sel.value = String(selectedAnio);
  }

  // ✅ NUEVO: "2026-09" -> "Septiembre 2026"
  const MESES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
  function formatPeriodoHuman(p) {
    const s = String(p ?? '');
    const m = s.match(/^(\d{4})-(\d{2})$/);
    if (!m) return s || 'Sin período';
    const anio = m[1];
    const mesIdx = Number(m[2]) - 1;
    if (mesIdx < 0 || mesIdx > 11) return s;
    return `${MESES[mesIdx]} ${anio}`;
  }

  // ✅ NUEVO: "2026-09-15" -> "15/09/2026"
  function formatFechaHuman(iso) {
    const s = String(iso ?? '');
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return s;
    return `${m[3]}/${m[2]}/${m[1]}`;
  }

  function openModal() {
    const modal = $('modalGasto');
    if (!modal) return;

    $('formGasto')?.reset();
    if ($('gastoFecha')) $('gastoFecha').value = todayISO();

    modal.classList.remove('hidden');
    updateResumen();
  }

  // ✅ NUEVO: resumen en vivo dentro del modal de carga de gasto
  function updateResumen() {
    const selTipo = $('gastoTipo');
    const selResp = $('gastoResponsable');
    const fecha = $('gastoFecha')?.value || '';
    const montoRaw = $('gastoMonto')?.value || '';

    const tipoTxt = selTipo?.selectedOptions?.[0]?.textContent || '';
    const respTxt = selResp?.selectedOptions?.[0]?.textContent || '';
    const monto = Number(montoRaw || 0);

    const elTipo = $('resumenTipo');
    const elResp = $('resumenResponsable');
    const elFecha = $('resumenFecha');
    const elMonto = $('resumenMonto');

    if (elTipo) elTipo.textContent = (tipoTxt && tipoTxt !== 'Seleccionar...' && tipoTxt !== 'Cargando...') ? tipoTxt : 'Tipo de gasto';
    if (elResp) elResp.textContent = (respTxt && respTxt !== 'Seleccionar...' && respTxt !== 'Cargando...') ? respTxt : 'Responsable';
    if (elFecha) elFecha.textContent = fecha ? formatFechaHuman(fecha) : 'Fecha';
    if (elMonto) elMonto.textContent = money.format(Number.isFinite(monto) ? monto : 0);
  }

function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

  function closeModal() {
    const modal = $('modalGasto');
    if (!modal) return;
    modal.classList.add('hidden');
  }

  function renderGastos(gastos = []) {
    const tbody = $('gastosTableBody');
    if (!tbody) return;

    tbody.innerHTML = '';
    gastos.forEach(g => {
      const tr = document.createElement('tr');

      const periodo = (g.periodo ?? '').toString();
      const tipo = g.tipo_gasto ?? g.tipo_nombre ?? g.tipo ?? '';
      const responsable = g.responsable ?? g.responsable_nombre ?? '';
      const monto = Number(g.monto ?? 0);

      tr.innerHTML = `
        <td>${escapeHtml(periodo)}</td>
        <td>${escapeHtml(tipo)}</td>
        <td>${escapeHtml(responsable)}</td>
        <td><strong>${money.format(monto)}</strong></td>
        <td>
          <button class="btn-del" data-act="del" data-id="${g.id}" title="Eliminar">🗑️</button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  function setTotal(total) {
    const el = $('totalPeriodo');
    if (!el) return;
    el.textContent = money.format(Number(total || 0));
  }

  // =============================
  // Loads
  // =============================
  async function loadTipos() {
    const clubId = getActiveClubId();
    const sel = $('gastoTipo');
    if (!sel) return;

    sel.innerHTML = `<option value="">Cargando...</option>`;

    const res = await fetchAuth(`/club/${clubId}/config/tipos-gasto`);
    const data = await safeJson(res);

    if (!res.ok || !data.ok) {
      sel.innerHTML = `<option value="">Error cargando</option>`;
      return;
    }

    const items = data.tipos || [];
    tiposGastoCache = items; // ✅ NUEVO: guardamos el monto habitual de cada tipo
    sel.innerHTML = `<option value="">Seleccionar...</option>`;
    items.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t.id;
      opt.textContent = t.nombre;
      sel.appendChild(opt);
    });
  }

  // ✅ NUEVO: al elegir un tipo de gasto, si tiene un monto habitual
  // configurado (Configuración > Tipos de gasto), lo completa en el campo
  // Monto. Se puede editar libremente después, no queda bloqueado.
  function autocompletarMontoGasto() {
    const tipoId = $('gastoTipo')?.value;
    const tipo = tiposGastoCache.find(t => String(t.id) === String(tipoId));
    const inputMonto = $('gastoMonto');
    if (!inputMonto) return;
    // ✅ FIX: si el tipo elegido tiene monto configurado, lo completa; si NO
    // tiene (o no se seleccionó ningún tipo), limpia el campo en vez de
    // dejar el monto del tipo anterior — antes, al cambiar de "Electricidad"
    // (con monto) a "Compras" (sin monto), el 10000 de Electricidad quedaba
    // pisado en el campo como si fuera el de Compras.
    if (tipo && tipo.monto !== null && tipo.monto !== undefined) {
      inputMonto.value = Number(tipo.monto);
    } else {
      inputMonto.value = '';
    }
  }

  async function loadResponsables() {
    const clubId = getActiveClubId();
    const sel = $('gastoResponsable');
    if (!sel) return;

    sel.innerHTML = `<option value="">Cargando...</option>`;

    const res = await fetchAuth(`/club/${clubId}/config/responsables`);
    const data = await safeJson(res);

    if (!res.ok || !data.ok) {
      sel.innerHTML = `<option value="">Error cargando</option>`;
      return;
    }

    const items = data.responsables || [];
    sel.innerHTML = `<option value="">Seleccionar...</option>`;
    items.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.id;
      opt.textContent = r.nombre;
      sel.appendChild(opt);
    });

// También llenar selector de cuenta/medio
  const selCuenta = $('gastoCuenta');
  if (selCuenta) {
    selCuenta.innerHTML = `<option value="">Seleccionar...</option>`;
    items.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.nombre;      // guardamos el nombre como texto (igual que pagos/ingresos)
      opt.textContent = r.nombre;
      selCuenta.appendChild(opt);
    });
  }
  }

  // ✅ NUEVO: actividades y categorías deportivas (opcionales en cada gasto)
  let actividadesCache = [];
  let categoriasCache = [];

  async function loadActividadesCategorias() {
    const clubId = getActiveClubId();
    try {
      const [rA, rC] = await Promise.all([
        fetchAuth(`/club/${clubId}/config/actividades`),
        fetchAuth(`/club/${clubId}/config/categorias`),
      ]);
      const dA = await safeJson(rA);
      const dC = await safeJson(rC);
      actividadesCache = (rA.ok && dA.ok) ? (dA.actividades || []) : [];
      categoriasCache = (rC.ok && dC.ok) ? (dC.categorias || []) : [];
    } catch (e) {
      console.error('Error cargando actividades/categorías', e);
      actividadesCache = [];
      categoriasCache = [];
    }
    llenarSelectsClasif();
  }

  function llenarSelectsClasif() {
    const llenar = (id, items, vacio, valor) => {
      const sel = $(id);
      if (!sel) return;
      sel.innerHTML = `<option value="">${vacio}</option>` +
        items.map(x => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.nombre)}</option>`).join('');
      sel.value = valor || '';
    };
    llenar('gastoActividad', actividadesCache, 'Sin actividad');
    llenar('gastoCategoria', categoriasCache, 'Sin categoría');
    llenar('gastoClasifActividad', actividadesCache, 'Sin actividad');
    llenar('gastoClasifCategoria', categoriasCache, 'Sin categoría');
  }

  // Modal "asignar actividad/categoría" de un gasto ya cargado
  let gastoClasifId = null;

  function abrirClasifGasto(id, actividadId, categoriaId) {
    gastoClasifId = id;
    llenarSelectsClasif();
    if ($('gastoClasifActividad')) $('gastoClasifActividad').value = actividadId || '';
    if ($('gastoClasifCategoria')) $('gastoClasifCategoria').value = categoriaId || '';
    $('modalGastoClasif')?.classList.remove('hidden');
  }

  function cerrarClasifGasto() {
    gastoClasifId = null;
    $('modalGastoClasif')?.classList.add('hidden');
  }

  async function guardarClasifGasto() {
    if (!gastoClasifId) return;
    const clubId = getActiveClubId();
    const res = await fetchAuth(`/club/${clubId}/gastos/${gastoClasifId}/clasificacion`, {
      method: 'PATCH',
      json: true,
      body: JSON.stringify({
        actividad_id: $('gastoClasifActividad')?.value || null,
        categoria_id: $('gastoClasifCategoria')?.value || null,
      }),
    });
    const data = await safeJson(res);
    if (!res.ok || !data.ok) {
      alert(data.error || 'Error guardando actividad/categoría');
      return;
    }
    cerrarClasifGasto();
    await loadGastos();
  }

  async function loadGastos() {
  const clubId = getActiveClubId();
  const anio = Number($('gastosAnioSelect')?.value || selectedAnio) || new Date().getFullYear();

  // 🔧 El servidor devuelve como máximo 200 gastos por pedido (los más nuevos primero).
  // Antes se pedía una sola vez, así que en clubes con muchos gastos los meses más
  // viejos del año no aparecían. Ahora se piden todas las páginas del año.
  const LIM = 500;
  const MAX_PAGINAS = 40; // tope de seguridad (20.000 gastos)
  const todos = [];

  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const qs = new URLSearchParams();
    qs.set('desde', `${anio}-01`);
    qs.set('hasta', `${anio}-12`);
    qs.set('limit', String(LIM));
    qs.set('offset', String(pagina * LIM));
    const url = `/club/${clubId}/gastos?${qs.toString()}`;

    const res = await fetchAuth(url);
    const data = await safeJson(res);
    if (!res.ok || !data.ok) {
      alert(data.error || 'Error cargando gastos');
      return;
    }

    const lote = data.gastos || [];
    todos.push(...lote);
    if (lote.length < LIM) break;
  }

  renderGastosGrouped(todos);
}

function renderGastosGrouped(gastos = []) {
  const cont = $('gastosAccordions');
  if (!cont) return;
  cont.innerHTML = '';

  // agrupar por periodo (YYYY-MM)
  const groups = new Map();
  gastos.forEach(g => {
    const p = (g.periodo || '').toString() || 'Sin período';
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push(g);
  });

  // ordenar desc por periodo (YYYY-MM)
  const periodos = Array.from(groups.keys()).sort((a,b) => b.localeCompare(a));

  let totalGlobal = 0;

  periodos.forEach((p, idx) => {
    const items = groups.get(p) || [];
    const totalMes = items.reduce((acc, x) => acc + Number(x.monto || 0), 0);
    totalGlobal += totalMes;

    const accId = `acc_${p.replace('-', '')}`;

    const rowsHtml = items.map(g => `
      <tr>
  <td>${escapeHtml(g.tipo_gasto ?? g.tipo ?? '')}</td>
  <td>${escapeHtml(g.responsable ?? '')}</td>
  <td><strong>${money.format(Number(g.monto || 0))}</strong></td>
  <td class="col-clasif">${[g.actividad, g.categoria].filter(Boolean).map(escapeHtml).join(' · ') || '—'}</td>
  <td class="col-observacion">${escapeHtml(g.descripcion ?? '')}</td>
  <td style="text-align:right; white-space:nowrap;">
    <button class="btn-del" data-act="clasif" data-id="${g.id}" data-actividad="${escapeHtml(g.actividad_id || '')}" data-categoria="${escapeHtml(g.categoria_id || '')}" title="Asignar actividad / categoría">🏷️</button>
    <button class="btn-del" data-act="del" data-id="${g.id}" title="Eliminar">🗑️</button>
  </td>
</tr>
    `).join('');

    cont.insertAdjacentHTML('beforeend', `
      <div class="accordion ${idx === 0 ? 'open' : ''}">
        <div class="accordion-header" data-target="${accId}">
          <div class="accordion-left">
            <span class="accordion-arrow">▶</span>
            <span>📅 ${escapeHtml(formatPeriodoHuman(p))}</span>
          </div>
          <div class="gs-accordion-total">Total: ${money.format(totalMes)}</div>
        </div>

        <div id="${accId}" class="accordion-body ${idx === 0 ? '' : 'hidden'}">
          <div class="table-container">
            <table class="table table-gastos">
              <colgroup>
                <col class="col-tipo">
                <col class="col-responsable">
                <col class="col-monto">
                <col class="col-clasif">
                <col class="col-observacion">
                <col class="col-accion">
              </colgroup>
              <thead>
                <tr>
                  <th>Tipo de gasto</th>
<th>Responsable de cuenta</th>
<th>Monto</th>
<th>Actividad / Categoría</th>
<th>Observación</th>
<th>Acción</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml || `<tr>
  <td colspan="6" class="muted">Sin gastos</td>
</tr>`}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `);
  });

  setTotal(totalGlobal);
}

  // =============================
  // Actions
  // =============================
  async function createGasto() {
    const clubId = getActiveClubId();

    const tipo_gasto_id = $('gastoTipo')?.value;
    const responsable_id = $('gastoResponsable')?.value;

    const fecha_gasto = ($('gastoFecha')?.value || '').trim(); // YYYY-MM-DD
const periodo = fecha_gasto ? fecha_gasto.slice(0, 7) : ''; // YYYY-MM
    const monto = ($('gastoMonto')?.value || '').trim();
    const descripcion = ($('gastoDescripcion')?.value || '').trim();

    if (!tipo_gasto_id || !responsable_id || !fecha_gasto || !monto) {
  alert('Completá Tipo de gasto, Fecha, Responsable de cuenta y Monto.');
  return;
}


    const montoNum = Number(monto);
    if (Number.isNaN(montoNum) || montoNum < 0) {
      alert('Monto inválido.');
      return;
    }

    const payload = {
  periodo,
  fecha_gasto,              // ✅ fecha real seleccionada
  tipo_gasto_id,
  responsable_id,
  monto: montoNum,
  descripcion: descripcion || null,
  actividad_id: $('gastoActividad')?.value || null,   // ✅ NUEVO: opcional
  categoria_id: $('gastoCategoria')?.value || null    // ✅ NUEVO: opcional
};

    const btn = document.querySelector('#formGasto button[type="submit"]');
    if (btn) btn.disabled = true;

    try {
      const res = await fetchAuth(`/club/${clubId}/gastos`, {
        method: 'POST',
        body: JSON.stringify(payload),
        json: true
      });
      const data = await safeJson(res);

      if (!res.ok || !data.ok) {
        alert(data.error || 'Error guardando gasto');
        return;
      }

      closeModal();
      await loadGastos();
      alert('✅ Gasto registrado');
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function deleteGasto(id) {
    const clubId = getActiveClubId();

    const res = await fetchAuth(`/club/${clubId}/gastos/${id}`, { method: 'DELETE' });
    const data = await safeJson(res);

    if (!res.ok || !data.ok) {
      alert(data.error || 'Error eliminando gasto');
      return;
    }
    await loadGastos();
  }

  // =============================
  // Bind
  // =============================
  function bindOnce() {
    const root = document.querySelector('.section-gastos');
    if (!root) return;
    if (root.dataset.bound === '1') return;
    root.dataset.bound = '1';

    $('btnGastoAdd')?.addEventListener('click', openModal);
    $('btnGastoCancel')?.addEventListener('click', closeModal);

    $('gastosAnioSelect')?.addEventListener('change', async (e) => {
      selectedAnio = Number(e.target.value) || selectedAnio;
      await loadGastos();
    });

    $('formGasto')?.addEventListener('submit', (e) => {
      e.preventDefault();
      createGasto();
    });

    // ✅ NUEVO: autocompletar el monto con el habitual del tipo elegido
    // (se puede editar después). Va antes de updateResumen para que el
    // resumen ya muestre el monto autocompletado.
    $('gastoTipo')?.addEventListener('change', autocompletarMontoGasto);

    // ✅ NUEVO: resumen en vivo mientras se completa el formulario
    $('gastoTipo')?.addEventListener('change', updateResumen);
    $('gastoResponsable')?.addEventListener('change', updateResumen);
    $('gastoFecha')?.addEventListener('input', updateResumen);
    $('gastoMonto')?.addEventListener('input', updateResumen);

    $('gastosAccordions')?.addEventListener('click', async (ev) => {
  // toggle acordeón (si clickean header)
  const header = ev.target.closest('.accordion-header');
  if (header && !ev.target.closest('button')) {
    const acc = header.closest('.accordion');
    const targetId = header.dataset.target;
    const panel = targetId ? document.getElementById(targetId) : null;
    if (acc && panel) {
      const isOpen = !panel.classList.contains('hidden');
      panel.classList.toggle('hidden', isOpen);
      acc.classList.toggle('open', !isOpen);
    }
    return;
  }

  // delete
  const btn = ev.target.closest('button[data-act]');
  if (!btn) return;
  if (btn.dataset.act === 'clasif') {
    abrirClasifGasto(btn.dataset.id, btn.dataset.actividad, btn.dataset.categoria);
    return;
  }
  if (btn.dataset.act === 'del') {
    const id = btn.dataset.id;
    if (!id) return;
    if (!confirm('¿Eliminar gasto definitivamente?')) return;
    await deleteGasto(id);
  }
});

    // ✅ NUEVO: modal de actividad/categoría de un gasto ya cargado
    $('formGastoClasif')?.addEventListener('submit', (e) => {
      e.preventDefault();
      guardarClasifGasto();
    });
    $('btnGastoClasifCancel')?.addEventListener('click', cerrarClasifGasto);
    $('modalGastoClasif')?.addEventListener('click', (ev) => {
      if (ev.target && ev.target.id === 'modalGastoClasif') cerrarClasifGasto();
    });

    $('modalGasto')?.addEventListener('click', (ev) => {
      if (ev.target && ev.target.id === 'modalGasto') closeModal();
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !$('modalGasto')?.classList.contains('hidden')) closeModal();
    });
  }

  async function initGastosSection() {
    bindOnce();
    fillAniosGastos();
    await Promise.all([loadTipos(), loadResponsables(), loadActividadesCategorias()]);
    await loadGastos();
  }

  window.initGastosSection = initGastosSection;

  document.addEventListener('DOMContentLoaded', () => {
    if (document.querySelector('.section-gastos')) {
      initGastosSection();
    }
  });
})();