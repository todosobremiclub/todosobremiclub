// public/js/reportes.js
(() => {
  const $ = (id) => document.getElementById(id);

  // =============================
  // ESTADO GLOBAL
  // =============================
  let chartActividades = null;
  let chartIGMes = null;

  // Plugin para texto en el centro de un doughnut
  const centerTextPlugin = {
    id: 'centerText',
    beforeDraw(chart, args, opts) {
      const text = opts && opts.text;
      if (!text) return;

      const { ctx, chartArea: { left, right, top, bottom } } = chart;
      ctx.save();
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;

      ctx.font = '600 18px system-ui, -apple-system, BlinkMacSystemFont,"Segoe UI",sans-serif';
      ctx.fillStyle = '#111827';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, x, y);
      ctx.restore();
    }
  };

  const MESES = [
    'Enero','Febrero','Marzo','Abril','Mayo','Junio',
    'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
  ];

  const moneyARS = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });

  const actividadesState = {
    dimension: 'principal',        // ✅ NUEVO: 'principal' | 'adicionales'
    modo: 'actividades',           // 'actividades' | 'categorias' (solo aplica a dimension 'principal')
    actividadSeleccionada: null,
    actividadesRows: [],
    categoriasByActividad: {},     // { actividad: [ { categoria, cantidad } ] }
    adicionalesRows: []            // ✅ NUEVO: [ { actividad_adicional, cantidad } ]
  };

const impagosState = {
    anio: new Date().getFullYear(),
    rows: [],            // [{ anio, mes, cantidad, mes_num }]
    currentIndex: 0,
    page: 0,
    pageSize: 1000,       // suficientemente alto para traer todos los socios impagos en una sola página
    totalForCurrent: 0,
    actividad: '',       // filtro opcional (se combina con categoria si ambos están seleccionados)
    categoria: ''         // filtro opcional
  };

  const igState = {
    anualRows: [],       // [{ anio, ingresos, gastos }]
    years: [],
    yearIndex: 0,
    mesesRows: [],       // [{ mes, ingresos, gastos }]
    mesIndex: 0
  };

  const nuevosState = {
    anio: new Date().getFullYear(),
    rows: [],            // [{ anio, mes, mes_num, cantidad }]
    mesIndex: 0
  };

  const rankingState = {
    anio: new Date().getFullYear(),
    mes: new Date().getMonth() + 1
  };

  const cuentasState = {
    anio: new Date().getFullYear(),
    mes: new Date().getMonth() + 1
  };

const igRespState = {
  anio: new Date().getFullYear(),
  mes: new Date().getMonth() + 1
};

const evrState = {
 anio: new Date().getFullYear(),
 mes: new Date().getMonth() + 1
};

const igDiaState = {
  anio: new Date().getFullYear(),
  mes: new Date().getMonth() + 1
};



  // =============================
  // HELPERS AUTH + FETCH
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
    const headers = options.headers ?? {};
    headers['Authorization'] = 'Bearer ' + getToken();
    if (options.json) headers['Content-Type'] = 'application/json';

    const { json, ...rest } = options;
    const res = await fetch(url, { ...rest, headers });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { ok: false, error: text };
    }

    if (res.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('activeClubId');
      alert('Sesión inválida o expirada.');
      window.location.href = '/admin.html';
      throw new Error('401');
    }

    return { res, data };
  }

// ===============================
// DESCARGA CON TOKEN (PDF / EXCEL)
// ===============================

async function downloadWithToken({ url, filename }) {
  const res = await fetch(url, {
  method: 'GET',
  headers: {
    Authorization: 'Bearer ' + getToken(),
    Accept: 'application/pdf, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  }
});

  // Si vuelve JSON de error (ej Token requerido), lo mostramos claro
  const ct = res.headers.get('content-type') || '';
  if (!res.ok) {
  let msg = `Error descargando (${res.status})`;

  if (ct.includes('application/json')) {
    const data = await res.json().catch(() => null);
    if (data?.error) msg = data.error;

  } else if (ct.includes('text/html')) {
    // ✅ Evita mostrar el HTML de Express ("Cannot GET ...")
    msg = 'No se pudo exportar. El reporte no está disponible o falta configurar el endpoint.';

  } else {
    // Para texto plano: limitamos tamaño para que no rompa la UI
    const txt = await res.text().catch(() => '');
    if (txt) msg = txt.slice(0, 200);
  }
 
  document.getElementById('exportModal')?.classList.add('hidden');
  alert(msg);
  return;
}

  const blob = await res.blob();

  // Descargar
  const a = document.createElement('a');
  const blobUrl = URL.createObjectURL(blob);
  a.href = blobUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(blobUrl);
}

  // =============================
  // HELPERS GENERALES
  // =============================
  function showLoading(el, msg = 'Cargando...') {
    if (!el) return;
    el.innerHTML = `<div class="muted">${msg}</div>`;
  }

  function showError(el, msg = 'Error') {
    if (!el) return;
    el.innerHTML = `<div class="muted" style="color:#b91c1c;">${msg}</div>`;
  }

  	
    
function formatFecha(d) {
  if (!d) return '';

  // ✅ Evita timezone (UTC-3)
  const str = String(d);
  const fecha = str.substring(0, 10);

  const parts = fecha.split('-');
  if (parts.length !== 3) return '';

  const yyyy = parts[0];
  const mm = parts[1];
  const dd = parts[2];

  return `${dd}-${mm}-${yyyy}`;
}


// =============================
// MODAL DETALLE (Ranking / Cuentas / IG Responsable)
// =============================
function ensureDetalleModal() {
  const modal = $('detalleModal');
  if (!modal) return null;
  if (modal.dataset.bound === '1') return modal;

  modal.dataset.bound = '1';
  const btnClose = $('detalleModalClose');
  const close = () => modal.classList.add('hidden');

  if (btnClose) btnClose.addEventListener('click', (e) => { e.preventDefault(); close(); });
  modal.addEventListener('click', (ev) => { if (ev.target === modal) close(); });

  return modal;
}

function setDetalleHeader({ title, sub }) {
  const t = $('detalleModalTitle');
  const s = $('detalleModalSub');
  if (t) t.textContent = title || 'Detalle';
  if (s) s.textContent = sub || '';
}

function setDetalleFooter({ info, total }) {
  const i = $('detalleModalInfo');
  const tot = $('detalleModalTotal');
  if (i) i.textContent = info || '';
  if (tot) tot.textContent = total || '';
}

function renderTableGeneric({ columns, rows, moneyKey = 'monto', dateKey = 'fecha' }) {
  if (!rows || !rows.length) {
    return `<div class="muted small">Sin movimientos para este filtro.</div>`;
  }

  const total = rows.reduce((a, r) => a + Number(r[moneyKey] || 0), 0);

  const head = columns.map(c => `<th>${c.label}</th>`).join('');
  const body = rows.map(r => `
    <tr>
      ${columns.map(c => {
        const v = r[c.key];
        if (c.key === moneyKey) return `<td style="text-align:right;">${moneyARS.format(Number(v || 0))}</td>`;
        if (c.key === dateKey) return `<td>${formatFecha(v)}</td>`;
        return `<td>${v ?? ''}</td>`;
      }).join('')}
    </tr>
  `).join('');

  return {
    html: `
      <table class="socios-table" style="font-size:12px;">
        <thead><tr>${head}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    `,
    total
  };
}

// ✅ NUEVO: estado del filtro Actividad/Categoría del modal de detalle
// genérico (por ahora solo lo usa "Ingresos · Cuotas", igual que el panel
// de Cuotas impagas).
const detalleFiltroState = {
  baseUrl: '',
  actividad: '',
  categoria: ''
};

// Arma la URL final sumando los filtros (si hay alguno seleccionado) a la
// URL base que nos pasó el caller de openDetalleModal.
function buildDetalleUrlConFiltros() {
  if (!detalleFiltroState.baseUrl) return '';
  const url = new URL(detalleFiltroState.baseUrl, window.location.origin);
  if (detalleFiltroState.actividad) url.searchParams.set('actividad', detalleFiltroState.actividad);
  else url.searchParams.delete('actividad');
  if (detalleFiltroState.categoria) url.searchParams.set('categoria', detalleFiltroState.categoria);
  else url.searchParams.delete('categoria');
  return url.pathname + url.search;
}

// Reutiliza los mismos endpoints de configuración que ya usa el filtro de
// Cuotas impagas para poblar los combos de Actividad / Categoría.
async function cargarFiltrosDetalle() {
  const clubId = getActiveClubId();

  const [rAct, rCat] = await Promise.all([
    fetchAuth(`/club/${clubId}/config/actividades`),
    fetchAuth(`/club/${clubId}/config/categorias`)
  ]);

  const selAct = $('detalleFiltroActividad');
  if (selAct) {
    const actual = selAct.value;
    selAct.innerHTML = '<option value="">Todas</option>';
    (rAct.data?.actividades || []).forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.nombre;
      opt.textContent = a.nombre;
      selAct.appendChild(opt);
    });
    selAct.value = actual || '';
  }

  const selCat = $('detalleFiltroCategoria');
  if (selCat) {
    const actual = selCat.value;
    selCat.innerHTML = '<option value="">Todas</option>';
    (rCat.data?.categorias || []).forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.nombre;
      opt.textContent = c.nombre;
      selCat.appendChild(opt);
    });
    selCat.value = actual || '';
  }
}

function bindFiltrosDetalle({ columns, moneyKey, dateKey }) {
  const selAct = $('detalleFiltroActividad');
  const selCat = $('detalleFiltroCategoria');

  const onFiltroChange = async () => {
    detalleFiltroState.actividad = selAct?.value || '';
    detalleFiltroState.categoria = selCat?.value || '';
    await cargarYRenderizarDetalle({ columns, moneyKey, dateKey });
  };

  if (selAct) selAct.onchange = onFiltroChange;
  if (selCat) selCat.onchange = onFiltroChange;
}

async function cargarYRenderizarDetalle({ columns, moneyKey, dateKey }) {
  const body = $('detalleModalBody');
  if (!body) return;

  body.innerHTML = `<div class="muted">Cargando detalle...</div>`;

  try {
    const url = buildDetalleUrlConFiltros();
    const { data } = await fetchAuth(url);
    if (!data.ok) {
      body.innerHTML = `<div class="muted" style="color:#b91c1c;">${data.error || 'Error cargando detalle'}</div>`;
      return;
    }

    // data.rows puede ser array o objeto (en IG Resp)
    const rows = Array.isArray(data.rows) ? data.rows : (data.rows || []);

    const rendered = renderTableGeneric({ columns, rows, moneyKey, dateKey });
    body.innerHTML = rendered.html;
    setDetalleFooter({
      info: `${rows.length} movimientos`,
      total: `Total: ${moneyARS.format(rendered.total)}`
    });
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="muted" style="color:#b91c1c;">${e.message || 'Error inesperado'}</div>`;
  }
}

async function openDetalleModal({ title, sub, url, columns, moneyKey, dateKey, filtros = false }) {
  const modal = ensureDetalleModal();
  const body = $('detalleModalBody');
  if (!modal || !body) return;

  setDetalleHeader({ title, sub });
  setDetalleFooter({ info: '', total: '' });
  modal.classList.remove('hidden');

  // ✅ NUEVO: mostrar/ocultar y (re)armar el filtro Actividad/Categoría
  // según lo que pida el caller. Se resetea cada vez que se abre el modal
  // para no arrastrar un filtro de un detalle distinto al anterior.
  const filtrosWrap = $('detalleFiltros');
  detalleFiltroState.baseUrl = url;
  detalleFiltroState.actividad = '';
  detalleFiltroState.categoria = '';

  if (filtrosWrap) {
    if (filtros) {
      filtrosWrap.classList.remove('hidden');
      filtrosWrap.style.display = 'flex';
      await cargarFiltrosDetalle();
      bindFiltrosDetalle({ columns, moneyKey, dateKey });
    } else {
      filtrosWrap.classList.add('hidden');
      filtrosWrap.style.display = 'none';
    }
  }

  await cargarYRenderizarDetalle({ columns, moneyKey, dateKey });
}

// =============================
// PANEL – SOCIOS LOGUEADOS EN LA APP
// =============================
async function loadSociosLogueados() {
  const kpi = $('logueadosCount');
  if (!kpi) return;

  try {
    const clubId = getActiveClubId();
    const { data } = await fetchAuth(`/club/${clubId}/reportes/socios-logueados`);
    if (!data.ok) {
      kpi.textContent = '–';
      return;
    }
    kpi.textContent = String(data.total || 0);
  } catch (e) {
    console.error(e);
    kpi.textContent = '–';
  }
}

async function openLogueadosDetalle() {
  const modal = ensureDetalleModal();
  const body = $('detalleModalBody');
  if (!modal || !body) return;

  setDetalleHeader({
    title: 'Socios logueados en la app',
    sub: 'Socios que ingresaron a la app al menos una vez.'
  });
  setDetalleFooter({ info: '', total: '' });
  body.innerHTML = `<div class="muted">Cargando listado...</div>`;
  modal.classList.remove('hidden');

  try {
    const clubId = getActiveClubId();
    const { data } = await fetchAuth(`/club/${clubId}/reportes/socios-logueados/detalle`);
    if (!data.ok) {
      body.innerHTML = `<div class="muted" style="color:#b91c1c;">${data.error || 'Error cargando listado'}</div>`;
      return;
    }

    const rows = data.rows || [];
    if (!rows.length) {
      body.innerHTML = `<div class="muted small">Todavía no hay socios logueados en la app.</div>`;
      setDetalleFooter({ info: '0 socios', total: '' });
      return;
    }

    const html = `
      <table class="socios-table" style="font-size:13px;">
        <thead>
          <tr>
            <th>N° Socio</th>
            <th>DNI</th>
            <th>Nombre</th>
            <th>Apellido</th>
            <th>Teléfono</th>
            <th>Último login</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(s => `
            <tr>
              <td>${s.numero_socio ?? ''}</td>
              <td>${s.dni ?? ''}</td>
              <td>${s.nombre ?? ''}</td>
              <td>${s.apellido ?? ''}</td>
              <td>${s.telefono ?? ''}</td>
              <td>${s.ultimo_login_app ? formatFecha(s.ultimo_login_app) : ''}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
    body.innerHTML = html;
    setDetalleFooter({ info: `${rows.length} socios`, total: '' });
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="muted" style="color:#b91c1c;">${e.message || 'Error inesperado'}</div>`;
  }
}

function bindLogueadosInteractions() {
  const kpi = $('logueadosCount');
  if (!kpi || kpi.dataset.bound === '1') return;
  kpi.dataset.bound = '1';
  kpi.addEventListener('click', () => openLogueadosDetalle());
}

  // =============================
  // PANEL 1 – ACTIVIDADES / CATEGORÍAS
  // =============================
  async function loadActividadesMain() {
    const cardTable = $('tablaActividades');
    const subtitle  = $('actividadesSubtitle');
    const resetBtn  = $('btnActividadesReset');
    if (!cardTable) return;

    actividadesState.dimension = 'principal';
    actividadesState.modo = 'actividades';
    actividadesState.actividadSeleccionada = null;
    actividadesState.categoriasByActividad = {};
    if (resetBtn) resetBtn.classList.add('hidden');
    if (subtitle) {
      subtitle.textContent = 'Distribución de socios activos por actividad. Hacé click en el gráfico para ver las categorías.';
    }
    setDimTabsUI();

    showLoading(cardTable, 'Cargando actividades...');

    try {
      const clubId = getActiveClubId();
      const { res, data } = await fetchAuth(`/club/${clubId}/reportes/socios-actividad-categoria`);
      if (!res.ok || !data.ok) {
        showError(cardTable, data.error || 'Error cargando actividades');
        return;
      }
      actividadesState.actividadesRows = data.rows || [];
      renderActividadesView();
    } catch (e) {
      console.error(e);
      showError(cardTable, e.message || 'Error inesperado cargando actividades');
    }
  }

  // ✅ NUEVO: carga la distribución por actividad adicional
  async function loadActividadesAdicionalesData() {
    const cardTable = $('tablaActividades');
    if (!cardTable) return;

    showLoading(cardTable, 'Cargando actividades adicionales...');

    try {
      const clubId = getActiveClubId();
      const { res, data } = await fetchAuth(`/club/${clubId}/reportes/socios-actividades-adicionales`);
      if (!res.ok || !data.ok) {
        showError(cardTable, data.error || 'Error cargando actividades adicionales');
        return;
      }
      actividadesState.adicionalesRows = data.rows || [];
      renderActividadesView();
    } catch (e) {
      console.error(e);
      showError(cardTable, e.message || 'Error inesperado cargando actividades adicionales');
    }
  }

  // ✅ NUEVO: refleja qué tab está activa (deshabilitando el botón activo)
  function setDimTabsUI() {
    const btnP = $('btnDimPrincipal');
    const btnA = $('btnDimAdicionales');
    if (btnP) btnP.disabled = (actividadesState.dimension === 'principal');
    if (btnA) btnA.disabled = (actividadesState.dimension === 'adicionales');
  }

  function destroyChartActividades() {
    if (chartActividades) {
      chartActividades.destroy();
      chartActividades = null;
    }
  }

  function renderActividadesView() {
    const cardTable   = $('tablaActividades');
    const subtitle    = $('actividadesSubtitle');
    const resetBtn    = $('btnActividadesReset');
    const detailBody  = $('detailActividadesBody');
    const canvas      = $('chartActividades');

    if (!canvas) return;

    destroyChartActividades();

    const ctx  = canvas.getContext('2d');
    const modo = actividadesState.modo;

    let labels      = [];
    let dataVals    = [];
    let totalSocios = 0;

    if (actividadesState.dimension === 'adicionales') {
      // ✅ NUEVO: distribución por actividad adicional (un solo nivel, sin drill-down)
      const rows = actividadesState.adicionalesRows || [];
      labels      = rows.map(r => r.actividad_adicional || 'Sin actividad adicional');
      dataVals    = rows.map(r => Number(r.cantidad || 0));
      totalSocios = rows.reduce((acc, r) => acc + Number(r.cantidad || 0), 0);

      if (subtitle) {
        subtitle.textContent = rows.length
          ? 'Distribución de socios activos por actividad adicional (un socio con más de una se cuenta en cada una).'
          : 'Ningún socio activo tiene actividades adicionales cargadas.';
      }
      if (resetBtn) resetBtn.classList.add('hidden');
      if (detailBody) {
        detailBody.innerHTML = '';
      }

    } else if (modo === 'actividades') {
      const rows = actividadesState.actividadesRows || [];
      labels      = rows.map(r => r.actividad || 'Sin actividad');
      dataVals    = rows.map(r => Number(r.cantidad || 0));
      totalSocios = rows.reduce((acc, r) => acc + Number(r.cantidad || 0), 0);

      if (subtitle) {
        subtitle.textContent = 'Distribución de socios activos por actividad. Hacé click en el gráfico para ver las categorías.';
      }
      if (resetBtn) resetBtn.classList.add('hidden');
      if (detailBody) {
        detailBody.innerHTML = `<div class="muted small">Hacé click en el gráfico para ver categorías. El detalle de socios aparecerá aquí abajo.</div>`;
      }

    } else { // modo === 'categorias'
      const actividad = actividadesState.actividadSeleccionada || '';
      const catRows   = actividadesState.categoriasByActividad[actividad] || [];

      labels      = catRows.map(r => r.categoria || 'Sin categoría');
      dataVals    = catRows.map(r => Number(r.cantidad || 0));
      totalSocios = catRows.reduce((acc, r) => acc + Number(r.cantidad || 0), 0);

      if (subtitle) {
        subtitle.textContent = `Categorías dentro de la actividad "${actividad}".`;
      }
      if (resetBtn) resetBtn.classList.remove('hidden');
      if (detailBody) {
        detailBody.innerHTML = `<div class="muted small">Hacé click en una categoría para ver el listado de socios.</div>`;
      }
    }

    if (cardTable) cardTable.innerHTML = '';

    chartActividades = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data: dataVals,
          backgroundColor: [
            '#22c55e','#3b82f6','#f97316',
            '#e11d48','#a855f7','#06b6d4',
            '#facc15','#64748b','#16a34a'
          ],
          borderWidth: 1
        }]
      },
      options: {
        cutout: '60%',
        plugins: {
          legend: { position: 'right' },
          centerText: { text: String(totalSocios) }
        },
        maintainAspectRatio: false
      },
      plugins: [centerTextPlugin]
    });
  }

  async function loadCategoriasForActividad(actividad) {
    const key = actividad || '';
    if (!key) return;

    if (!actividadesState.categoriasByActividad[key]) {
      try {
        const clubId = getActiveClubId();
        const params = new URLSearchParams({ actividad: key });
        const url = `/club/${clubId}/reportes/socios-actividad-categoria/detalle?${params.toString()}`;
        const { data } = await fetchAuth(url);
        if (!data.ok) {
          alert(data.error || 'Error cargando categorías');
          return;
        }
        actividadesState.categoriasByActividad[key] = data.rows || [];
      } catch (e) {
        console.error(e);
        alert(e.message || 'Error cargando categorías');
        return;
      }
    }

    actividadesState.modo = 'categorias';
    actividadesState.actividadSeleccionada = key;
    renderActividadesView();
  }

  async function loadSociosForActividadCategoria(actividad, categoria) {
    const detailBody = $('detailActividadesBody');
    if (!detailBody) return;

    showLoading(detailBody, `Cargando socios de ${actividad} / ${categoria}...`);

    try {
      const clubId = getActiveClubId();
      const params = new URLSearchParams({
        actividad,
        categoria,
        activo: '1'
      });
      const url = `/club/${clubId}/reportes/socios-actividad-categoria/detalle?${params.toString()}`;
      const { data } = await fetchAuth(url);
      if (!data.ok) {
        showError(detailBody, data.error || 'Error cargando socios');
        return;
      }
      const rows = data.rows || [];
      if (!rows.length) {
        showError(detailBody, 'No hay socios en esa categoría.');
        return;
      }

      const html = `
        <table class="socios-table" style="font-size:13px;">
          <thead>
            <tr>
              <th>N° Socio</th>
              <th>DNI</th>
              <th>Nombre</th>
              <th>Apellido</th>
              <th>Teléfono</th>
              <th>Fecha ingreso</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(s => `
              <tr>
                <td>${s.numero_socio ?? ''}</td>
                <td>${s.dni ?? ''}</td>
                <td>${s.nombre ?? ''}</td>
                <td>${s.apellido ?? ''}</td>
                <td>${s.telefono ?? ''}</td>
                <td>${s.fecha_ingreso ? String(s.fecha_ingreso).substring(0,10) : ''}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
      detailBody.innerHTML = html;
    } catch (e) {
      console.error(e);
      showError(detailBody, e.message || 'Error inesperado cargando socios');
    }
  }

  function bindActividadesInteractions() {
    const resetBtn = $('btnActividadesReset');
    const canvas   = $('chartActividades');

    if (canvas) {
      canvas.addEventListener('click', (evt) => {
        if (!chartActividades) return;
        if (actividadesState.dimension !== 'principal') return; // ✅ NUEVO: sin drill-down en "Adicionales" por ahora

        const points = chartActividades.getElementsAtEventForMode(
          evt,
          'nearest',
          { intersect: true },
          true
        );
        if (!points || !points.length) return;
        const idx = points[0].index;

        if (actividadesState.modo === 'actividades') {
          const rows = actividadesState.actividadesRows || [];
          const row  = rows[idx];
          if (row && row.actividad) {
            loadCategoriasForActividad(row.actividad);
          }
        } else {
          const actividad = actividadesState.actividadSeleccionada;
          const catRows   = actividadesState.categoriasByActividad[actividad] || [];
          const row       = catRows[idx];
          if (row && actividad && row.categoria) {
            loadSociosForActividadCategoria(actividad, row.categoria);
          }
        }
      });
    }

    // ✅ NUEVO: toggle actividad principal / actividades adicionales
    const btnDimPrincipal   = $('btnDimPrincipal');
    const btnDimAdicionales = $('btnDimAdicionales');

    if (btnDimPrincipal) {
      btnDimPrincipal.addEventListener('click', () => {
        if (actividadesState.dimension === 'principal') return;
        actividadesState.dimension = 'principal';
        actividadesState.modo = 'actividades';
        actividadesState.actividadSeleccionada = null;
        setDimTabsUI();
        renderActividadesView();
      });
    }

    if (btnDimAdicionales) {
      btnDimAdicionales.addEventListener('click', async () => {
        if (actividadesState.dimension === 'adicionales') return;
        actividadesState.dimension = 'adicionales';
        setDimTabsUI();
        if (!actividadesState.adicionalesRows.length) {
          await loadActividadesAdicionalesData();
        } else {
          renderActividadesView();
        }
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        actividadesState.modo = 'actividades';
        actividadesState.actividadSeleccionada = null;
        renderActividadesView();
      });
    }
  }

  // =============================
  // PANEL 2 – IMPAGOS POR MES
  // =============================

  // Carga las opciones de los combos de filtro (Actividad / Categoría) del
  // panel de Cuotas impagas. El filtro se aplica tanto al conteo/detalle en
  // pantalla como al reporte exportado (PDF/Excel) para el mismo panel.
  async function cargarFiltrosImpagos() {
    const clubId = getActiveClubId();

    const [rAct, rCat] = await Promise.all([
      fetchAuth(`/club/${clubId}/config/actividades`),
      fetchAuth(`/club/${clubId}/config/categorias`)
    ]);

    const selAct = $('impagosFiltroActividad');
    if (selAct) {
      const actual = selAct.value;
      selAct.innerHTML = '<option value="">Todas</option>';
      (rAct.data?.actividades || []).forEach(a => {
        const opt = document.createElement('option');
        opt.value = a.nombre;
        opt.textContent = a.nombre;
        selAct.appendChild(opt);
      });
      selAct.value = actual || '';
    }

    const selCat = $('impagosFiltroCategoria');
    if (selCat) {
      const actual = selCat.value;
      selCat.innerHTML = '<option value="">Todas</option>';
      (rCat.data?.categorias || []).forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.nombre;
        opt.textContent = c.nombre;
        selCat.appendChild(opt);
      });
      selCat.value = actual || '';
    }
  }

  function bindImpagosFiltros() {
    const selAct = $('impagosFiltroActividad');
    const selCat = $('impagosFiltroCategoria');
    if (!selAct && !selCat) return;

    const onFiltroChange = async () => {
      impagosState.actividad = selAct?.value || '';
      impagosState.categoria = selCat?.value || '';
      await loadImpagosData();
      // Si el modal de detalle está abierto, refrescamos también su listado
      const modal = $('impagosModal');
      if (modal && !modal.classList.contains('hidden')) {
        impagosState.page = 0;
        await loadImpagosPageForCurrent();
      }
    };

    if (selAct && selAct.dataset.bound !== '1') {
      selAct.dataset.bound = '1';
      selAct.addEventListener('change', onFiltroChange);
    }
    if (selCat && selCat.dataset.bound !== '1') {
      selCat.dataset.bound = '1';
      selCat.addEventListener('change', onFiltroChange);
    }
  }

  async function loadImpagosData(anio) {
    const tabela = $('tablaImpagos');
    const detailBody = $('detailImpagosBody');
    if (anio) impagosState.anio = anio;
    if (tabela) showLoading(tabela, 'Cargando morosidad...');

    try {
      const clubId = getActiveClubId();
      const params = new URLSearchParams({ anio: String(impagosState.anio) });
      if (impagosState.actividad) params.set('actividad', impagosState.actividad);
      if (impagosState.categoria) params.set('categoria', impagosState.categoria);
      const url = `/club/${clubId}/reportes/impagos-mes?${params.toString()}`;
      const { data } = await fetchAuth(url);
      if (!data.ok) {
        if (tabela) showError(tabela, data.error || 'Error cargando impagos');
        return;
      }
      // Preservar el mes que se estaba viendo (por ej. si se cambió el
      // filtro mientras el modal mostraba un mes distinto al actual).
      const mesPrevioSeleccionado = impagosState.rows[impagosState.currentIndex]?.mes_num;

      const rows = data.rows || [];
      impagosState.rows = rows;

      const now = new Date();
      const currentMonth = now.getMonth() + 1;
      const mesAConservar = mesPrevioSeleccionado ?? currentMonth;
      let idx = 0;
      const found = rows.findIndex(r => Number(r.mes_num) === mesAConservar);
      if (found >= 0) idx = found;
      impagosState.currentIndex = idx;

      renderImpagosPanel();
      if (detailBody) {
        detailBody.innerHTML = '<div class="muted small">Hacé click en la cantidad de impagos para ver el listado de socios.</div>';
      }
    } catch (e) {
      console.error(e);
      if (tabela) showError(tabela, e.message || 'Error inesperado cargando impagos');
    }
  }

  function renderImpagosPanel() {
    const tabela = $('tablaImpagos');
    const kpi = $('impagosCount');
    const mesLabel = $('impagosMesLabel');
    const yearLabel = $('impagosYearLabel');

    if (!tabela || !kpi || !mesLabel || !yearLabel) return;

    const rows = impagosState.rows || [];
    if (!rows.length) {
      tabela.innerHTML = '<div class="muted">No hay datos de impagos para este año.</div>';
      kpi.textContent = '–';
      mesLabel.textContent = 'Sin datos';
      yearLabel.textContent = `Año ${impagosState.anio}`;
      return;
    }

    const idx = Math.max(0, Math.min(impagosState.currentIndex, rows.length - 1));
    impagosState.currentIndex = idx;
    const rowSel = rows[idx];

    kpi.textContent = rowSel.cantidad ?? rowSel.cantidad === 0 ? rowSel.cantidad : '0';
    mesLabel.textContent = rowSel.mes;
    yearLabel.textContent = `Año ${rowSel.anio}`;

    const html = `
      <table class="socios-table" style="font-size:13px;">
        <thead>
          <tr>
            <th>Mes</th>
            <th style="text-align:right;">Socios sin pago</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((r, i) => `
            <tr class="row-impago ${i === idx ? 'row-selected' : ''}"
                data-index="${i}">
              <td>${r.mes}</td>
              <td style="text-align:right;">${r.cantidad}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
    tabela.innerHTML = html;
  }

  // MODAL IMPAGOS
  function ensureImpagosModal() {
    const modal = $('impagosModal');
    if (!modal) return null;

    if (modal.dataset.bound === '1') return modal;
    modal.dataset.bound = '1';

    const btnClose = $('impagosModalClose');
    const btnPrev  = $('impagosModalPrev');
    const btnNext  = $('impagosModalNext');

    const close = () => modal.classList.add('hidden');

    if (btnClose) {
      btnClose.addEventListener('click', (e) => { e.preventDefault(); close(); });
    }

    modal.addEventListener('click', (ev) => {
      if (ev.target === modal) close();
    });

    if (btnPrev) {
      btnPrev.addEventListener('click', async () => {
        if (impagosState.page <= 0) return;
        impagosState.page -= 1;
        await loadImpagosPageForCurrent();
      });
    }

    if (btnNext) {
      btnNext.addEventListener('click', async () => {
        const maxPage = Math.max(
          0,
          Math.ceil(impagosState.totalForCurrent / impagosState.pageSize) - 1
        );
        if (impagosState.page >= maxPage) return;
        impagosState.page += 1;
        await loadImpagosPageForCurrent();
      });
    }

    return modal;
  }

  async function openImpagosModalForCurrent() {
    const rows = impagosState.rows || [];
    if (!rows.length) return;

    const idx = impagosState.currentIndex;
    const sel = rows[idx];

    const modal   = ensureImpagosModal();
    const titleEl = $('impagosModalTitle');
    const subEl   = $('impagosModalSub');

    if (!modal) return;

    if (titleEl) titleEl.textContent = 'Cuotas impagas';
    if (subEl) subEl.textContent = `${sel.mes} ${sel.anio} · socios activos sin registro de pago`;

    impagosState.page = 0;
    modal.classList.remove('hidden');

    // El filtro de Actividad/Categoría vive dentro de este modal: lo
    // poblamos y bindeamos recién al abrir el listado.
    await cargarFiltrosImpagos();
    bindImpagosFiltros();

    await loadImpagosPageForCurrent();
  }

  async function loadImpagosPageForCurrent() {
    const rows = impagosState.rows || [];
    const idx  = impagosState.currentIndex;
    const body = $('impagosModalBody');
    const info = $('impagosModalInfo');

    if (!body || !rows.length) return;

    const sel   = rows[idx];
    const limit = impagosState.pageSize;
    const offset= impagosState.page * impagosState.pageSize;

    body.innerHTML = '<div class="muted">Cargando socios impagos...</div>';
    if (info) info.textContent = '';

    try {
      const clubId = getActiveClubId();
      const params = new URLSearchParams({
        anio:   String(sel.anio),
        mes:    String(sel.mes_num),
        limit:  String(limit),
        offset: String(offset)
      });
      if (impagosState.actividad) params.set('actividad', impagosState.actividad);
      if (impagosState.categoria) params.set('categoria', impagosState.categoria);

      const url = `/club/${clubId}/reportes/impagos-mes/detalle?${params.toString()}`;
      const { data } = await fetchAuth(url);

      if (!data.ok) {
        body.innerHTML = `<div class="muted" style="color:#b91c1c;">${data.error || 'Error cargando socios'}</div>`;
        return;
      }

const items = data.items || [];
      impagosState.totalForCurrent = Number(data.total || items.length);

      const totalMontoEl = $('impagosModalTotalMonto');

      if (!items.length) {
        body.innerHTML = '<div class="muted">No hay socios impagos para este mes.</div>';
        if (info) info.textContent = '';
        if (totalMontoEl) totalMontoEl.textContent = '';
        return;
      }

      const html = `
        <table class="socios-table" style="font-size:13px;">
          <thead>
            <tr>
              <th>N° Socio</th>
              <th>DNI</th>
              <th>Apellido</th>
              <th>Nombre</th>
              <th>Actividad</th>
              <th>Categoría</th>
              <th>Monto cuota</th>
              <th>Fecha ingreso</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(s => `
              <tr>
                <td>${s.numero_socio ?? ''}</td>
                <td>${s.dni ?? ''}</td>
                <td>${s.apellido ?? ''}</td>
                <td>${s.nombre ?? ''}</td>
                <td>${s.actividad ?? ''}</td>
                <td>${s.categoria ?? ''}</td>
                <td style="text-align:right;">${moneyARS.format(Number(s.monto_cuota || 0))}</td>
                <td>${formatFecha(s.fecha_ingreso)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
      body.innerHTML = html;

      if (info) {
        const desde = offset + 1;
        const hasta = offset + items.length;
        info.textContent = `Mostrando ${desde}-${hasta} de ${impagosState.totalForCurrent} socios impagos`;
      }

      if (totalMontoEl) {
        const totalMonto = Number(data.totalMonto || 0);
        totalMontoEl.textContent = `Total adeudado: ${moneyARS.format(totalMonto)}`;
      }

    } catch (e) {
      console.error(e);
      body.innerHTML = `<div class="muted" style="color:#b91c1c;">${e.message || 'Error inesperado cargando socios impagos'}</div>`;
      const totalMontoEl = $('impagosModalTotalMonto');
      if (totalMontoEl) totalMontoEl.textContent = '';
    }
  }

  async function loadImpagosDetalleForCurrent() {
    await openImpagosModalForCurrent();
  }

  function bindImpagosInteractions() {
    const kpi    = $('impagosCount');
    const btnPrev= $('btnImpagosPrev');
    const btnNext= $('btnImpagosNext');
    const tabela = $('tablaImpagos');

    if (kpi) {
      kpi.style.cursor = 'pointer';
      kpi.addEventListener('click', () => {
        loadImpagosDetalleForCurrent();
      });
    }

    if (btnPrev) {
      btnPrev.addEventListener('click', () => {
        if (!impagosState.rows.length) return;
        impagosState.currentIndex =
          (impagosState.currentIndex - 1 + impagosState.rows.length) % impagosState.rows.length;
        renderImpagosPanel();
      });
    }

    if (btnNext) {
      btnNext.addEventListener('click', () => {
        if (!impagosState.rows.length) return;
        impagosState.currentIndex =
          (impagosState.currentIndex + 1) % impagosState.rows.length;
        renderImpagosPanel();
      });
    }

    if (tabela) {
      tabela.addEventListener('click', (ev) => {
        const row = ev.target.closest('.row-impago');
        if (!row) return;
        const idx = Number(row.dataset.index || '0');
        impagosState.currentIndex = idx;
        renderImpagosPanel();
      });
    }
  }

  // =============================
  // PANEL 3 – INGRESOS VS GASTOS
  // =============================
  function destroyChartIG() {
    if (chartIGMes) {
      chartIGMes.destroy();
      chartIGMes = null;
    }
  }

  async function loadIGAnual() {
    const detailBody = $('detailIngresosBody');
    if (detailBody) {
      detailBody.innerHTML = '<div class="muted small">Seleccioná un mes para ver el detalle de ingresos y gastos.</div>';
    }

    try {
      const clubId = getActiveClubId();
      const { data } = await fetchAuth(`/club/${clubId}/reportes/ingresos-vs-gastos`);
      if (!data.ok) {
        showError($('card-ingresos'), data.error || 'Error cargando ingresos vs gastos');
        return;
      }
      const rows = data.rows || [];
      igState.anualRows = rows;
      igState.years = rows.map(r => r.anio);
      if (!igState.years.length) return;

      igState.yearIndex = igState.years.length - 1;
      const currentYear = igState.years[igState.yearIndex];
      await loadIGMesesForYear(currentYear);
    } catch (e) {
      console.error(e);
      showError($('card-ingresos'), e.message || 'Error inesperado cargando ingresos vs gastos');
    }
  }

  async function loadIGMesesForYear(anio) {
    const canvas = $('chartIGMes');
    if (!canvas) return;

    try {
      const clubId = getActiveClubId();
      const params = new URLSearchParams({ anio: String(anio) });
      const { data } = await fetchAuth(`/club/${clubId}/reportes/ingresos-vs-gastos/meses?${params.toString()}`);
      if (!data.ok) {
        showError($('card-ingresos'), data.error || 'Error cargando meses');
        return;
      }
      igState.mesesRows = data.rows || [];

      const now = new Date();
      const currentMonth = now.getFullYear() === anio ? now.getMonth() + 1 : null;
      let idx = 0;
      if (currentMonth) {
        const found = igState.mesesRows.findIndex(r => MESES.indexOf(r.mes) + 1 === currentMonth);
        if (found >= 0) idx = found;
      }
      igState.mesIndex = idx;
      renderIGPanel();
    } catch (e) {
      console.error(e);
      showError($('card-ingresos'), e.message || 'Error inesperado cargando meses');
    }
  }

  function renderIGPanel() {
    const canvas    = $('chartIGMes');
    const anioLabel = $('igAnioLabel');
    const mesLabel  = $('igMesLabel');
    const anualIng  = $('igAnualIngresos');
    const anualGas  = $('igAnualGastos');
    const anualRes  = $('igAnualResultado');
    const mesIngEl  = $('igMesIngresos');
    const mesGasEl  = $('igMesGastos');
    const mesResEl  = $('igMesResultado');
    const detailBody= $('detailIngresosBody');

    if (!canvas || !anioLabel || !mesLabel || !anualIng || !anualGas || !anualRes) return;

    const ctx = canvas.getContext('2d');
    destroyChartIG();

    const anioActual = igState.years[igState.yearIndex];
    anioLabel.textContent = `Año ${anioActual}`;

    const rowAnual = igState.anualRows.find(r => r.anio === anioActual) || { ingresos: 0, gastos: 0 };
    const totalIng = Number(rowAnual.ingresos || 0);
    const totalGas = Number(rowAnual.gastos || 0);
    const totalRes = totalIng - totalGas;

    anualIng.textContent = moneyARS.format(totalIng);
    anualGas.textContent = moneyARS.format(totalGas);
    anualRes.textContent = moneyARS.format(totalRes);

    const meses = igState.mesesRows || [];
    if (!meses.length) {
      mesLabel.textContent = 'Sin datos';
      if (detailBody) {
        detailBody.innerHTML = '<div class="muted small">No hay datos mensuales para este año.</div>';
      }
      if (mesIngEl) mesIngEl.textContent = '–';
      if (mesGasEl) mesGasEl.textContent = '–';
      if (mesResEl) mesResEl.textContent = '–';
      return;
    }

    const idx = Math.max(0, Math.min(igState.mesIndex, meses.length - 1));
    igState.mesIndex = idx;
    const rowSel = meses[idx];

    const ingMes = Number(rowSel.ingresos || 0);
    const gasMes = Number(rowSel.gastos || 0);
    const resMes = ingMes - gasMes;

    mesLabel.textContent = rowSel.mes;
    if (mesIngEl) mesIngEl.textContent = moneyARS.format(ingMes);
    if (mesGasEl) mesGasEl.textContent = moneyARS.format(gasMes);
    if (mesResEl) mesResEl.textContent = moneyARS.format(resMes);

    const labelsFull  = meses.map(r => r.mes);
    const ingValsFull = meses.map(r => Number(r.ingresos || 0));
    const gasValsFull = meses.map(r => Number(r.gastos   || 0));

    // Ventana de 5 meses centrada
    let start = Math.max(0, idx - 2);
    let end   = Math.min(meses.length, idx + 3);

    const labels  = labelsFull.slice(start, end);
    const ingVals = ingValsFull.slice(start, end);
    const gasVals = gasValsFull.slice(start, end);

    chartIGMes = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Ingresos', data: ingVals, backgroundColor: '#22c55e' },
          { label: 'Gastos',   data: gasVals, backgroundColor: '#ef4444' }
        ]
      },
      options: {
        responsive:true,
        maintainAspectRatio:false,
        scales:{
          x:{ beginAtZero:true },
          y:{ beginAtZero:true }
        },
        onClick: (evt, elements) => {
          if (!elements || !elements.length) return;
          const idxLocal = elements[0].index;
          const label    = labels[idxLocal];
          const globalIdx= labelsFull.indexOf(label);
          if (globalIdx >= 0) {
            igState.mesIndex = globalIdx;
            renderIGPanel();
            loadIGDetalleMes(anioActual, globalIdx + 1);
          }
        },
        plugins:{
          tooltip:{
            callbacks:{
              label:(context)=>{
                const valor = context.raw || 0;
                return `${context.dataset.label}: ${moneyARS.format(valor)}`;
              }
            }
          }
        }
      }
    });

    loadIGDetalleMes(anioActual, idx + 1);
  }

  async function loadIGDetalleMes(anio, mesNum) {
    const detailBody = $('detailIngresosBody');
    if (!detailBody) return;
    showLoading(detailBody, `Cargando detalle de ${MESES[mesNum - 1]} ${anio}...`);

    try {
      const clubId = getActiveClubId();
      const params = new URLSearchParams({
        anio: String(anio),
        mes:  String(mesNum),
        tipo: 'todos'
      });
      const { data } = await fetchAuth(`/club/${clubId}/reportes/ingresos-vs-gastos/detalle?${params.toString()}`);
      if (!data.ok) {
        showError(detailBody, data.error || 'Error cargando detalle de ingresos/gastos');
        return;
      }

      const rowsIng = (data.rows && data.rows.ingresos) || [];
      const rowsGas = (data.rows && data.rows.gastos) || [];

      const htmlIng = rowsIng.length
        ? `
          <h4 style="margin:4px 0 6px;">Ingresos</h4>
          <table class="socios-table" style="font-size:12px;">
            <thead>
              <tr>
                <th>Origen</th>
                <th>Fecha</th>
                <th>Monto</th>
                <th>Socio</th>
              </tr>
            </thead>
            <tbody>
              ${rowsIng.map(r => `
                <tr>
                  <td>${r.origen ?? ''}</td>
                  <td>${formatFecha(r.fecha_pago)}</td>
                  <td>${moneyARS.format(Number(r.monto || 0))}</td>
                  <td>${r.apellido ?? ''} ${r.nombre ?? ''}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `
        : '<div class="muted small">Sin ingresos para este mes.</div>';

      const htmlGas = rowsGas.length
        ? `
          <h4 style="margin:10px 0 6px;">Gastos</h4>
          <table class="socios-table" style="font-size:12px;">
            <thead>
              <tr>
                <th>Tipo</th>
                <th>Responsable</th>
                <th>Fecha</th>
                <th>Monto</th>
              </tr>
            </thead>
            <tbody>
              ${rowsGas.map(r => `
                <tr>
                  <td>${r.tipo_gasto ?? ''}</td>
                  <td>${r.responsable ?? ''}</td>
                  <td>${formatFecha(r.fecha_gasto)}</td>
                  <td>${moneyARS.format(Number(r.monto || 0))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `
        : '<div class="muted small">Sin gastos para este mes.</div>';

      detailBody.innerHTML = htmlIng + htmlGas;
    } catch (e) {
      console.error(e);
      showError(detailBody, e.message || 'Error inesperado cargando detalle de ingresos/gastos');
    }
  }

  function bindIGInteractions() {
    const btnMesPrev = $('btnIGMesPrev');
    const btnMesNext = $('btnIGMesNext');
    const btnAnioPrev= $('btnIGAnioPrev');
    const btnAnioNext= $('btnIGAnioNext');

    if (btnMesPrev) {
      btnMesPrev.addEventListener('click', () => {
        if (!igState.mesesRows.length) return;
        igState.mesIndex = (igState.mesIndex - 1 + igState.mesesRows.length) % igState.mesesRows.length;
        renderIGPanel();
      });
    }

    if (btnMesNext) {
      btnMesNext.addEventListener('click', () => {
        if (!igState.mesesRows.length) return;
        igState.mesIndex = (igState.mesIndex + 1) % igState.mesesRows.length;
        renderIGPanel();
      });
    }

    if (btnAnioPrev) {
      btnAnioPrev.addEventListener('click', async () => {
        const n = igState.years.length;
        if (!n) return;
        igState.yearIndex = (igState.yearIndex - 1 + n) % n;
        const anio = igState.years[igState.yearIndex];
        await loadIGMesesForYear(anio);
      });
    }

    if (btnAnioNext) {
      btnAnioNext.addEventListener('click', async () => {
        const n = igState.years.length;
        if (!n) return;
        igState.yearIndex = (igState.yearIndex + 1) % n;
        const anio = igState.years[igState.yearIndex];
        await loadIGMesesForYear(anio);
      });
    }
  }

  // =============================
  // SOCIOS NUEVOS POR MES (ABAJO IZQUIERDA)
  // =============================
  async function loadNuevos() {
    const tabela = $('tablaNuevos');
    showLoading(tabela, 'Cargando meses...');

    try {
      const clubId = getActiveClubId();
      const anio   = nuevosState.anio;
      const url    = `/club/${clubId}/reportes/socios-nuevos-mes/meses?anio=${anio}`;
      const { data } = await fetchAuth(url);
      if (!data.ok) {
        showError(tabela, data.error || 'Error cargando socios nuevos');
        return;
      }

      const rows = data.rows || [];
      // agregamos el año a cada fila
      nuevosState.rows = rows.map(r => ({
        ...r,
        anio
      }));

      const now = new Date();
      const mesAct = now.getMonth() + 1;
      let idx = nuevosState.rows.findIndex(r => r.mes_num === mesAct);
      if (idx < 0) idx = 0;
      nuevosState.mesIndex = idx;

      renderNuevos();
    } catch (e) {
      console.error(e);
      showError($('tablaNuevos'), e.message || 'Error inesperado cargando socios nuevos');
    }
  }

  function renderNuevos() {
    const rows = nuevosState.rows;
    const idx  = nuevosState.mesIndex;
    const sel  = rows[idx];

    $('nuevosCount').textContent = sel ? sel.cantidad : '–';

    const labelMes = sel ? `${sel.mes} ${sel.anio}` : '';
    $('nuevosMesLabel').textContent = labelMes;

    const tabela = $('tablaNuevos');
    if (!tabela) return;

    const html = `
      <div class="small-table">
        <table>
          <thead>
            <tr>
              <th>Mes</th>
              <th style="text-align:right;">Nuevos</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map((r,i)=>`
              <tr data-index="${i}" class="row-nuevo" style="cursor:pointer;">
                <td>${r.mes}</td>
                <td style="text-align:right;">${r.cantidad}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
    tabela.innerHTML = html;
  }

  async function loadNuevosDetalle(idx) {
  const row = nuevosState.rows[idx];
  const modal = $('nuevosModal');
  const body = $('nuevosModalBody');
  const sub  = $('nuevosModalSub');

  if (!row || !modal || !body || !sub) return;

  sub.textContent = `${row.mes} ${row.anio}`;
  showLoading(body, `Cargando socios nuevos de ${row.mes} ${row.anio}...`);
  modal.classList.remove('hidden');

  try {
    const clubId = getActiveClubId();
    const url = `/club/${clubId}/reportes/socios-nuevos-mes/detalle?anio=${row.anio}&mes=${row.mes_num}`;
    const { data } = await fetchAuth(url);

    if (!data.ok) {
      showError(body, data.error || 'Error cargando socios nuevos');
      return;
    }

    const socios = data.rows || [];
    if (!socios.length) {
      showError(body, 'No hay socios nuevos en ese mes.');
      return;
    }

    const html = `
      <table class="socios-table" style="font-size:13px;">
        <thead>
          <tr>
            <th>N°</th>
            <th>DNI</th>
            <th>Apellido</th>
            <th>Nombre</th>
            <th>Actividad</th>
            <th>Fecha ingreso</th>
          </tr>
        </thead>
        <tbody>
          ${socios.map(s => `
            <tr>
              <td>${s.numero_socio ?? ''}</td>
              <td>${s.dni ?? ''}</td>
              <td>${s.apellido ?? ''}</td>
              <td>${s.nombre ?? ''}</td>
              <td>${s.actividad ?? ''}</td>
              <td>${formatFecha(s.fecha_ingreso)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
    body.innerHTML = html;
  } catch (e) {
    console.error(e);
    showError(body, e.message || 'Error inesperado cargando socios nuevos');
  }
}



 
// =============================
// RANKING INGRESO / GASTO (ABAJO CENTRO)
// =============================
async function loadRanking() {
  const body = $('rankingBody');
  if (!body) return;
  showLoading(body, 'Cargando ranking...');

  try {
    const clubId = getActiveClubId();
    const { anio, mes } = rankingState;
    $('rankMesLabel').textContent = MESES[mes - 1];

    const urlIng = `/club/${clubId}/reportes/ingresos-por-tipo/tipos?anio=${anio}&mes=${mes}`;
    const urlGas = `/club/${clubId}/reportes/gastos-por-tipo/tipos?anio=${anio}&mes=${mes}`;

    const [{ data: dIng }, { data: dGas }] = await Promise.all([
      fetchAuth(urlIng),
      fetchAuth(urlGas)
    ]);

    if (!dIng.ok || !dGas.ok) {
      showError(body, (dIng.error || dGas.error) || 'Error cargando ranking');
      return;
    }

    const ingresos = dIng.rows || [];
    const gastos = dGas.rows || [];

    const totalIng = ingresos.reduce((a, b) => a + Number(b.total || 0), 0) || 1;
    const totalGas = gastos.reduce((a, b) => a + Number(b.total || 0), 0) || 1;

    const topIng = [...ingresos]
      .sort((a, b) => Number(b.total) - Number(a.total))
      .slice(0, 3);

    const topGas = [...gastos]
      .sort((a, b) => Number(b.total) - Number(a.total))
      .slice(0, 3);

    const html = `
      <h4 class="ranking-title">Top ingresos</h4>
      <div class="small-table">
        <table>
          <tbody>
            ${topIng.map(r => `
              <tr class="row-ranking"
                  data-kind="ingreso-tipo"
                  data-tipo="${encodeURIComponent(r.tipo)}"
                  style="cursor:pointer;">
                <td>${r.tipo}</td>
                <td style="text-align:right;">${moneyARS.format(Number(r.total || 0))}</td>
                <td style="text-align:right;">${((Number(r.total || 0) * 100) / totalIng).toFixed(1)}%</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <h4 class="ranking-title" style="margin-top:10px;">Top gastos</h4>
      <div class="small-table">
        <table>
          <tbody>
            ${topGas.map(r => `
              <tr class="row-ranking"
                  data-kind="gasto-tipo"
                  data-tipo_gasto="${encodeURIComponent(r.tipo_gasto || r.tipo)}"
                  style="cursor:pointer;">
                <td>${r.tipo_gasto || r.tipo}</td>
                <td style="text-align:right;">${moneyARS.format(Number(r.total || 0))}</td>
                <td style="text-align:right;">${((Number(r.total || 0) * 100) / totalGas).toFixed(1)}%</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
    body.innerHTML = html;
  } catch (e) {
    console.error(e);
    showError(body, e.message || 'Error inesperado cargando ranking');
  }
}


 
// =============================
// CUENTAS (INGRESOS / GASTOS) – ABAJO DERECHA
// =============================
async function loadCuentas() {
  const body = $('cuentasBody');
  if (!body) return;
  showLoading(body, 'Cargando datos...');

  try {
    const clubId = getActiveClubId();
    const { anio, mes } = cuentasState;
    $('cuentasMesLabel').textContent = MESES[mes - 1];

    const urlGas = `/club/${clubId}/reportes/gastos-responsable-mes/responsables?anio=${anio}&mes=${mes}`;
    const urlIng = `/club/${clubId}/reportes/ingresos-por-responsable?anio=${anio}&mes=${mes}`;

    const [{ data: dGas }, { data: dIng }] = await Promise.all([
      fetchAuth(urlGas),
      fetchAuth(urlIng)
    ]);

    if (!dGas.ok || !dIng.ok) {
      showError(body, (dGas.error || dIng.error) || 'Error cargando cuentas');
      return;
    }

    const gastos = dGas.rows || [];
    const ingresos = dIng.rows || [];

    const html = `
      <h4 class="ranking-title">Ingresos por responsable</h4>
      <div class="small-table">
        <table>
          <tbody>
            ${ingresos.map(r => `
              <tr class="row-cuentas"
                  data-kind="ingreso-cuenta"
                  data-cuenta="${encodeURIComponent(r.responsable)}"
                  style="cursor:pointer;">
                <td>${r.cuenta || r.responsable || r.tipo}</td>
                <td style="text-align:right;">${moneyARS.format(Number(r.total || 0))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>

      <h4 class="ranking-title" style="margin-top:10px;">Gastos por responsable</h4>
      <div class="small-table">
        <table>
          <tbody>
            ${gastos.map(r => `
              <tr class="row-cuentas"
                  data-kind="gasto-responsable"
                  data-responsable="${encodeURIComponent(r.responsable)}"
                  style="cursor:pointer;">
                <td>${r.responsable}</td>
                <td style="text-align:right;">${moneyARS.format(Number(r.total || 0))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
    body.innerHTML = html;
  } catch (e) {
    console.error(e);
    showError(body, e.message || 'Error inesperado cargando cuentas');
  }
}


// =============================
// INGRESOS VS GASTOS POR RESPONSABLE
// =============================
async function loadIGResp() {
  const body = $('igRespBody');
  if (!body) return;

  showLoading(body, 'Cargando datos...');

  try {
    const clubId = getActiveClubId();
    const { anio, mes } = igRespState;

    $('igRespMesLabel').textContent = `${MESES[mes - 1]} ${anio}`;

    const url =
      `/club/${clubId}/reportes/ingresos-vs-gastos-por-responsable?anio=${anio}&mes=${mes}`;

    const { data } = await fetchAuth(url);

    if (!data.ok) {
      showError(body, data.error || 'Error cargando reporte');
      return;
    }

    if (!data.rows || !data.rows.length) {
      body.innerHTML = `<div class="muted small">Sin datos para este mes.</div>`;
      return;
    }

    body.innerHTML = `
      <div class="small-table">
        <table>
          <thead>
            <tr>
              <th class="col-resp">Responsable</th>
              <th class="col-ing col-num">Ingresos</th>
              <th class="col-gas col-num">Gastos</th>
              <th class="col-res col-num">Resultado</th>
            </tr>
          </thead>
          <tbody>
            ${data.rows.map(r => {
              const ing = Number(r.ingresos || 0);
              const gas = Number(r.gastos || 0);
              const res = ing - gas;
              const color = res < 0 ? '#b91c1c' : '#111827';

              return `
                <tr class="row-igresp"
                    data-responsable="${encodeURIComponent(r.responsable)}">
                  <td class="col-resp">${r.responsable}</td>

                  <td class="col-ing col-num cell-igresp"
                      data-click="ingresos"
                      style="cursor:pointer; text-decoration:underline;">
                    ${moneyARS.format(ing)}
                  </td>

                  <td class="col-gas col-num cell-igresp"
                      data-click="gastos"
                      style="cursor:pointer; text-decoration:underline;">
                    ${moneyARS.format(gas)}
                  </td>

                  <td class="col-res col-num"
                      style="font-weight:600; color:${color};">
                    ${moneyARS.format(res)}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  } catch (e) {
    console.error(e);
    showError(body, 'Error inesperado cargando reporte');
  }
}

// =============================
// DETALLE – LISTENERS DE CLICK (POPUP)
// =============================

// 1) Ranking por Gastos / Ingresos
function bindRankingDetalleClicks() {
  const body = $('rankingBody');
  if (!body || body.dataset.boundDetalle === '1') return;
  body.dataset.boundDetalle = '1';

  body.addEventListener('click', (ev) => {
    const tr = ev.target.closest('.row-ranking');
    if (!tr) return;

    const clubId = getActiveClubId();
    const { anio, mes } = rankingState;
    const mesLabel = `${MESES[mes - 1]} ${anio}`;

    // Ingresos por tipo
    if (tr.dataset.kind === 'ingreso-tipo') {
      const tipo = decodeURIComponent(tr.dataset.tipo || '');
      const esCuotas = tipo === 'Cuotas';
      openDetalleModal({
        title: `Ingresos · ${tipo}`,
        sub: mesLabel,
        url: `/club/${clubId}/reportes/ingresos-por-tipo/detalle-mes?anio=${anio}&mes=${mes}&tipo=${encodeURIComponent(tipo)}`,
        columns: esCuotas
          ? [
              { key: 'fecha', label: 'Fecha' },
              { key: 'descripcion', label: 'Descripción' },
              { key: 'cuenta', label: 'Cuenta' },
              { key: 'socio_nombre', label: 'Socio' },
              { key: 'monto', label: 'Monto' }
            ]
          : [
              { key: 'fecha', label: 'Fecha' },
              { key: 'descripcion', label: 'Descripción' },
              { key: 'cuenta', label: 'Cuenta' },
              { key: 'socio_nombre', label: 'Socio' },
              { key: 'monto', label: 'Monto' }
            ],
        moneyKey: 'monto',
        dateKey: 'fecha',
        // ✅ NUEVO: filtro por Actividad/Categoría, solo tiene sentido
        // cuando el ingreso es de Cuotas (hay un socio detrás de cada fila).
        filtros: esCuotas
      });
    }

    // Gastos por tipo
    if (tr.dataset.kind === 'gasto-tipo') {
      const tipoGasto = decodeURIComponent(tr.dataset.tipo_gasto || '');
      openDetalleModal({
        title: `Gastos · ${tipoGasto}`,
        sub: mesLabel,
        url: `/club/${clubId}/reportes/gastos-por-tipo/detalle-mes?anio=${anio}&mes=${mes}&tipo_gasto=${encodeURIComponent(tipoGasto)}`,
        columns: [
          { key: 'fecha_gasto', label: 'Fecha' },
          { key: 'descripcion', label: 'Descripción' },
          { key: 'responsable', label: 'Responsable' },
          { key: 'monto', label: 'Monto' }
        ],
        moneyKey: 'monto',
        dateKey: 'fecha_gasto'
      });
    }
  });
}

// 2) Ingresos / Gastos por Responsable
function bindCuentasDetalleClicks() {
  const body = $('cuentasBody');
  if (!body || body.dataset.boundDetalle === '1') return;
  body.dataset.boundDetalle = '1';

  body.addEventListener('click', (ev) => {
    const tr = ev.target.closest('.row-cuentas');
    if (!tr) return;

    const clubId = getActiveClubId();
    const { anio, mes } = cuentasState;
    const mesLabel = `${MESES[mes - 1]} ${anio}`;

    if (tr.dataset.kind === 'ingreso-cuenta') {
      const cuenta = decodeURIComponent(tr.dataset.cuenta || '');
      openDetalleModal({
        title: `Ingresos · ${cuenta}`,
        sub: mesLabel,
        url: `/club/${clubId}/reportes/ingresos-por-responsable/detalle?anio=${anio}&mes=${mes}&cuenta=${encodeURIComponent(cuenta)}`,
        columns: [
  { key: 'fecha', label: 'Fecha' },
  { key: 'origen', label: 'Origen' },
  { key: 'descripcion', label: 'Descripción' },
  { key: 'socio_nombre', label: 'Socio' },
  { key: 'monto', label: 'Monto' }
],

        moneyKey: 'monto',
        dateKey: 'fecha'
      });
    }

    if (tr.dataset.kind === 'gasto-responsable') {
      const responsable = decodeURIComponent(tr.dataset.responsable || '');
      openDetalleModal({
        title: `Gastos · ${responsable}`,
        sub: mesLabel,
        url: `/club/${clubId}/reportes/gastos-responsable-mes/detalle?anio=${anio}&mes=${mes}&responsable=${encodeURIComponent(responsable)}`,
        columns: [
          { key: 'fecha_gasto', label: 'Fecha' },
          { key: 'descripcion', label: 'Descripción' },
          { key: 'tipo_gasto', label: 'Tipo' },
          { key: 'monto', label: 'Monto' }
        ],
        moneyKey: 'monto',
        dateKey: 'fecha_gasto'
      });
    }
  });
}

// 3) Ingresos vs Gastos por Responsable
function bindIGRespDetalleClicks() {
  const body = $('igRespBody');
  if (!body || body.dataset.boundDetalle === '1') return;
  body.dataset.boundDetalle = '1';

  body.addEventListener('click', async (ev) => {
    const cell = ev.target.closest('.cell-igresp');
    if (!cell) return;

    const tr = ev.target.closest('.row-igresp');
    if (!tr) return;

    const clubId = getActiveClubId();
    const { anio, mes } = igRespState;

    const responsable = decodeURIComponent(tr.dataset.responsable || '');
    const tipo = cell.dataset.click; // 'ingresos' | 'gastos'
    const mesLabel = `${MESES[mes - 1]} ${anio}`;

    const url =
      `/club/${clubId}/reportes/ingresos-vs-gastos-por-responsable/detalle` +
      `?anio=${anio}&mes=${mes}&responsable=${encodeURIComponent(responsable)}&tipo=${tipo}`;

    // Abrimos modal y cargamos nosotros (este endpoint devuelve { rows: { ingresos:[], gastos:[] } })
    const modal = ensureDetalleModal();
    const modalBody = $('detalleModalBody');
    if (!modal || !modalBody) return;

    setDetalleHeader({
      title: `${tipo === 'ingresos' ? 'Ingresos' : 'Gastos'} · ${responsable}`,
      sub: mesLabel
    });

    setDetalleFooter({ info: '', total: '' });
    modalBody.innerHTML = `<div class="muted">Cargando detalle...</div>`;
    modal.classList.remove('hidden');

    try {
      const { data } = await fetchAuth(url);
      if (!data.ok) {
        modalBody.innerHTML =
          `<div class="muted" style="color:#b91c1c;">${data.error || 'Error cargando detalle'}</div>`;
        return;
      }

      const rowsObj = data.rows || {};
      const rows = Array.isArray(rowsObj[tipo]) ? rowsObj[tipo] : [];

      if (!rows.length) {
        modalBody.innerHTML = `<div class="muted small">Sin movimientos para este filtro.</div>`;
        setDetalleFooter({ info: `0 movimientos`, total: `Total: ${moneyARS.format(0)}` });
        return;
      }

      // Columnas según lo que devuelve el backend de este endpoint: tipo_item, periodo, descripcion, monto
      const columns = (tipo === 'ingresos')
        ? [
            { key: 'tipo_item', label: 'Origen' },
            { key: 'periodo', label: 'Fecha' }, // YYYY-MM
            { key: 'descripcion', label: 'Descripción' },
            { key: 'socio', label: 'Socio' },
            { key: 'monto', label: 'Monto' }
          ]
        : [
            { key: 'tipo_item', label: 'Tipo' },
            { key: 'periodo', label: 'Fecha' }, // YYYY-MM
            { key: 'descripcion', label: 'Descripción' },
            { key: 'monto', label: 'Monto' }
          ];

      // dateKey con valor imposible para que NO intente formatFecha()
      const rendered = renderTableGeneric({
        columns,
        rows,
        moneyKey: 'monto',
        dateKey: '__none__'
      });

      modalBody.innerHTML = rendered.html;
      setDetalleFooter({
        info: `${rows.length} movimientos`,
        total: `Total: ${moneyARS.format(rendered.total)}`
      });

    } catch (e) {
      console.error(e);
      modalBody.innerHTML =
        `<div class="muted" style="color:#b91c1c;">${e.message || 'Error inesperado'}</div>`;
    }
  });
}


// ===============================
// MODAL EXPORTACIÓN REPORTES (AÑO / MES)
// ===============================
let exportConfig = null;

// Para exportar el estado ACTUAL del reporte de actividades/categorías
function exportExtraSociosActCat() {
  return {
    modo: actividadesState.modo || 'actividades', // 'actividades' | 'categorias'
    actividad: actividadesState.actividadSeleccionada || ''
  };
}

window.openExportModal = function ({ title, endpoint, extraKey = null }) {
  exportConfig = { title, endpoint, extraKey };

  // Debug opcional (te ayuda a confirmar que abre el reporte correcto)
  console.log('[OPEN EXPORT MODAL]', exportConfig);

  const isSociosActCatActual = (extraKey === 'sociosActCatActual');

  // título
  const t = document.getElementById('exportModalTitle');
  if (t) t.textContent = `Exportar – ${title}`;

  // subtítulo
  const sub = document.getElementById('exportModalSub');
  if (sub) {
    sub.textContent = isSociosActCatActual
      ? 'Seleccioná el formato del archivo'
      : 'Seleccioná período (Mes o Año) y formato';
  }

  // ✅ Ocultar/mostrar la fila completa de período (Período + Año + Mes)
  const periodoRow = document.getElementById('exportModalPeriodo')?.closest('div');
  if (periodoRow) {
    periodoRow.style.display = isSociosActCatActual ? 'none' : '';
  }

  // ✅ Caso especial: Socios Act/Cat ACTUAL → NO tocar selectores ni validaciones de período
  if (isSociosActCatActual) {
    document.body.style.overflow = 'hidden';
    document.getElementById('exportModal')?.classList.remove('hidden');
    return;
  }

  // ====== A partir de acá: modal con período (mes/año) ======

  const periodoSel = document.getElementById('exportModalPeriodo');
  const anioSel = document.getElementById('exportModalAnio');
  const mesSel  = document.getElementById('exportModalMes');

  if (!anioSel) {
    alert('Falta el selector de Año (exportModalAnio) en el HTML.');
    return;
  }

  // 1) Llenar años (actual y últimos 6)
  anioSel.innerHTML = '';
  const y0 = new Date().getFullYear();
  for (let y = y0; y >= y0 - 6; y--) {
    const opt = document.createElement('option');
    opt.value = String(y);
    opt.textContent = String(y);
    anioSel.appendChild(opt);
  }
  // default visible
  anioSel.value = String(y0);

  // 2) Defaults: período MES y mes actual
  if (periodoSel) periodoSel.value = 'mes';
  if (mesSel) mesSel.value = String(new Date().getMonth() + 1);

  // 3) Habilitar/deshabilitar mes según período
  const applyPeriodoUI = () => {
    const isAnio = (periodoSel?.value === 'anio');
    if (mesSel) mesSel.disabled = isAnio;
  };
  if (periodoSel) {
    periodoSel.onchange = applyPeriodoUI;
  }

  // ✅ AHORA sí: Caso especial Cuotas impagas → usar mes/año actualmente seleccionado en el panel
  // (IMPORTANTE: va DESPUÉS de llenar los selectores, para que no lo pise)
  if (endpoint === 'impagos-mes' && impagosState.rows.length) {
    const sel = impagosState.rows[impagosState.currentIndex];
    if (periodoSel) periodoSel.value = 'mes';
    if (anioSel) anioSel.value = String(sel.anio);
    if (mesSel)  mesSel.value  = String(sel.mes_num);
  }

// ✅ Caso especial: Ingresos vs Gastos por responsable → usar mes/año del reporte que estás viendo
if (endpoint === 'ingresos-vs-gastos-por-responsable') {
  const periodoSel = document.getElementById('exportModalPeriodo');
  const anioSel = document.getElementById('exportModalAnio');
  const mesSel  = document.getElementById('exportModalMes');

  if (periodoSel) periodoSel.value = 'mes';
  if (anioSel) anioSel.value = String(igRespState.anio);
  if (mesSel)  mesSel.value  = String(igRespState.mes);
}

  // Aplicar UI una vez que fijamos valores
  applyPeriodoUI();

  document.body.style.overflow = 'hidden';
  document.getElementById('exportModal')?.classList.remove('hidden');
};


window.closeExportModal = function () {
  document.getElementById('exportModal')?.classList.add('hidden');
  document.body.style.overflow = '';
  exportConfig = null;
};

// ===============================
// EXPORTAR INGRESOS VS GASTOS – RANGO DE FECHAS (EXCEL)
// ===============================
function isoToday() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const day = String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${day}`;
}
function isoFirstDayOfMonth() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  return `${y}-${m}-01`;
}
function openExportIGRangeModal() {
  const modal = document.getElementById('exportIGRangeModal');
  if (!modal) {
    alert('Falta el modal exportIGRangeModal en reportes.html');
    return;
  }
  const desde = document.getElementById('igExportDesde');
  const hasta = document.getElementById('igExportHasta');
  if (desde && !desde.value) desde.value = isoFirstDayOfMonth();
  if (hasta && !hasta.value) hasta.value = isoToday();
  document.body.style.overflow = 'hidden';
  modal.classList.remove('hidden');
}
function closeExportIGRangeModal() {
  const modal = document.getElementById('exportIGRangeModal');
  if (!modal) return;
  modal.classList.add('hidden');
  document.body.style.overflow = '';
}
async function confirmExportIGRangeExcel() {
  const desde = document.getElementById('igExportDesde')?.value;
  const hasta = document.getElementById('igExportHasta')?.value;
  if (!desde || !hasta) {
    alert('Seleccioná fecha inicio y fecha fin.');
    return;
  }
  if (desde > hasta) {
    alert('La fecha de inicio no puede ser mayor que la fecha fin.');
    return;
  }
  const clubId = getActiveClubId();
  const params = new URLSearchParams({ desde, hasta });
  const url = `/club/${clubId}/reportes/ingresos-vs-gastos/export/excel?${params.toString()}`;
  const filename = `Ingresos_vs_Gastos_Detalle_${desde}_a_${hasta}.xlsx`;
  await downloadWithToken({ url, filename });
  closeExportIGRangeModal();
}

window.confirmExport = async function (format) {
  if (!exportConfig) return;

  // club activo
  const clubId = getActiveClubId();

const periodo = document.getElementById('exportModalPeriodo')?.value || 'mes';

  // periodo elegido
  const anioEl = document.getElementById('exportModalAnio');
  const mesEl  = document.getElementById('exportModalMes');

  const anioStr = anioEl ? String(anioEl.value || '') : '';
  const mesStr  = mesEl  ? String(mesEl.value  || '') : '';

  const anio = Number(anioStr);
  const mes  = Number(mesStr);

  // ✅ Para Socios por Actividad/Categoría ACTUAL, no validamos período
if (exportConfig.extraKey !== 'sociosActCatActual') {
  if (!anioStr || Number.isNaN(anio) || anio < 2000 || anio > 2100) {
    alert('Seleccioná un año válido.');
    return;
  }
}

  if (periodo === 'mes' && exportConfig.extraKey !== 'sociosActCatActual') {
    if (!mesStr || Number.isNaN(mes) || mes < 1 || mes > 12) {
      alert('Seleccioná un mes válido.');
      return;
    }
  }


  // armar querystring (solo anio o anio+mes)
  const params = new URLSearchParams();

// ✅ Socios por Actividad/Categoría: SIN anio/mes (estado actual)
if (exportConfig.extraKey !== 'sociosActCatActual') {
  params.set('anio', String(anio));
  if (periodo === 'mes') params.set('mes', String(mes));
}


  // extras por reporte (solo implementamos Socios/Actividad-Categoría ahora)
 if (
  exportConfig.extraKey === 'sociosActCat' ||
  exportConfig.extraKey === 'sociosActCatActual'
) {
  const extra = exportExtraSociosActCat();
  if (extra.modo) params.set('modo', extra.modo);
  if (extra.modo === 'categorias' && extra.actividad) {
    params.set('actividad', extra.actividad);
  }
}

// ✅ Para export ACTUAL (sin período), avisamos al backend
if (exportConfig.extraKey === 'sociosActCatActual') {
  params.set('extra', 'actual');
}

// ✅ Cuotas impagas: exportar con el mismo filtro de Actividad/Categoría
// que está aplicado en el panel (se combinan con AND si se eligen los dos)
if (exportConfig.endpoint === 'impagos-mes') {
  if (impagosState.actividad) params.set('actividad', impagosState.actividad);
  if (impagosState.categoria) params.set('categoria', impagosState.categoria);
}

  // url final
  const url =
    `/club/${clubId}/reportes/${exportConfig.endpoint}/export/${format}?` +
    params.toString();

  // nombre archivo
  const periodoLabel =
  exportConfig.extraKey === 'sociosActCatActual'
    ? 'actual'
    : (periodo === 'mes'
        ? `${anio}-${String(mes).padStart(2, '0')}`
        : String(anio));

console.log('[EXPORT]', url);

  await downloadWithToken({
    url,
    filename: `${exportConfig.title.replace(/\s+/g, '_')}_${periodoLabel}.${format === 'pdf' ? 'pdf' : 'xlsx'}`
  });

  window.closeExportModal();
};


async function loadEsperadoVsRecaudado() {
  const elEsperado = $('evrEsperado');
  const elRecaudado = $('evrRecaudado');
  const elDiferencia = $('evrDiferencia');
  const elMesLabel = $('evrMesLabel');

  if (!elEsperado || !elRecaudado || !elDiferencia || !elMesLabel) return;

  try {
    const clubId = getActiveClubId();
    const { anio, mes } = evrState;

    elMesLabel.textContent = `${MESES[mes - 1]} ${anio}`;

    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/esperado-vs-recaudado?anio=${anio}&mes=${mes}`
    );

    if (!data.ok) {
      elEsperado.textContent = '–';
      elRecaudado.textContent = '–';
      elDiferencia.textContent = '–';
      return;
    }

    const esperado = Number(data.esperado || 0);
    const recaudado = Number(data.recaudado || 0);
    const diferencia = Number(data.diferencia || 0);

    elEsperado.textContent = moneyARS.format(esperado);
    elRecaudado.textContent = moneyARS.format(recaudado);
    elDiferencia.textContent = moneyARS.format(diferencia);

    elDiferencia.style.color = diferencia < 0 ? '#b91c1c' : '#16a34a';
    elDiferencia.style.fontWeight = '700';

  } catch (e) {
    console.error('❌ loadEsperadoVsRecaudado', e);
    if ($('evrEsperado')) $('evrEsperado').textContent = '–';
    if ($('evrRecaudado')) $('evrRecaudado').textContent = '–';
    if ($('evrDiferencia')) $('evrDiferencia').textContent = '–';
  }
}

async function loadEVRDetalle() {
  const body = $('evrDetalle');
  if (!body) return;

  showLoading(body, 'Cargando detalle por actividad...');

  try {
    const clubId = getActiveClubId();
    const { anio, mes } = evrState;

    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/esperado-vs-recaudado/detalle?anio=${anio}&mes=${mes}`
    );

    if (!data.ok) {
      showError(body, data.error || 'Error cargando detalle');
      return;
    }

    if (!data.rows || !data.rows.length) {
      body.innerHTML = `<div class="muted small">Sin datos.</div>`;
      return;
    }

    const html = `
      <div class="small-table">
        <table>
          <thead>
            <tr>
              <th>Actividad</th>
              <th style="text-align:right;">Esperado</th>
              <th style="text-align:right;">Recaudado</th>
              <th style="text-align:right;">Diferencia</th>
            </tr>
          </thead>
          <tbody>
            ${data.rows.map(r => {
              const diff = r.recaudado - r.esperado;
              const color = diff < 0 ? '#b91c1c' : '#16a34a';

              return `
                <tr>
                  <td>${r.actividad}</td>
                  <td style="text-align:right;">${moneyARS.format(r.esperado)}</td>
                  <td style="text-align:right;">${moneyARS.format(r.recaudado)}</td>
                  <td style="text-align:right; font-weight:600; color:${color};">
                    ${moneyARS.format(diff)}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

    body.innerHTML = html;

  } catch (e) {
    console.error(e);
    showError(body, 'Error inesperado');
  }
}
``

async function loadIngresosGastosDia() {
  const body = $('igDiaBody');
  const label = $('igDiaMesLabel');

  if (!body || !label) return;

  try {
    const clubId = getActiveClubId();
    const { anio, mes } = igDiaState;

    label.textContent = `${MESES[mes - 1]} ${anio}`;
    showLoading(body, 'Cargando días...');

    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/ingresos-gastos-por-dia?anio=${anio}&mes=${mes}`
    );

    if (!data.ok) {
      showError(body, data.error || 'Error cargando reporte');
      return;
    }

    if (!data.rows || !data.rows.length) {
      body.innerHTML = `<div class="muted small">Sin datos para este mes.</div>`;
      return;
    }

    const html = `
      <div class="small-table">
        <table>
          <thead>
            <tr>
              <th>Día</th>
              <th style="text-align:right;">Ingresos</th>
              <th style="text-align:right;">Gastos</th>
              <th style="text-align:right;">Resultado</th>
            </tr>
          </thead>
          <tbody>
            ${data.rows.map(r => {
              const ingresos = Number(r.ingresos || 0);
              const gastos = Number(r.gastos || 0);
              const resultado = Number(r.resultado || 0);
              const color = resultado < 0 ? '#b91c1c' : '#16a34a';

              return `
                <tr>
                  <td>${String(r.dia).padStart(2, '0')}</td>

                  <td
                    class="${ingresos > 0 ? 'cell-dia' : ''}"
                    data-tipo="ingresos"
                    data-fecha="${r.fecha}"
                    style="text-align:right; ${ingresos > 0 ? 'cursor:pointer; text-decoration:underline;' : ''}"
                  >
                    ${moneyARS.format(ingresos)}
                  </td>

                  <td
                    class="${gastos > 0 ? 'cell-dia' : ''}"
                    data-tipo="gastos"
                    data-fecha="${r.fecha}"
                    style="text-align:right; ${gastos > 0 ? 'cursor:pointer; text-decoration:underline;' : ''}"
                  >
                    ${moneyARS.format(gastos)}
                  </td>

                  <td style="text-align:right; font-weight:600; color:${color};">
                    ${moneyARS.format(resultado)}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;

    body.innerHTML = html;

  } catch (e) {
    console.error('❌ loadIngresosGastosDia', e);
    showError(body, 'Error inesperado');
  }
}

function bindIGDiaClicks() {
  const body = $('igDiaBody');
  if (!body || body.dataset.boundDetalleDia === '1') return;

  body.dataset.boundDetalleDia = '1';

  body.addEventListener('click', (ev) => {
    const cell = ev.target.closest('.cell-dia');
    if (!cell) return;

    const tipo = cell.dataset.tipo;
    const fecha = cell.dataset.fecha;

    if (!tipo || !fecha) return;

    const clubId = getActiveClubId();

    if (tipo === 'ingresos') {
      openDetalleModal({
        title: 'Ingresos del día',
        sub: fecha,
        url: `/club/${clubId}/reportes/ingresos-gastos-por-dia/detalle?fecha=${encodeURIComponent(fecha)}&tipo=ingresos`,
        columns: [
          { key: 'fecha', label: 'Fecha' },
          { key: 'origen', label: 'Origen' },
          { key: 'descripcion', label: 'Descripción' },
          { key: 'cuenta', label: 'Cuenta' },
          { key: 'socio_nombre', label: 'Socio' },
          { key: 'monto', label: 'Monto' }
        ],
        moneyKey: 'monto',
        dateKey: 'fecha'
      });
    }

    if (tipo === 'gastos') {
      openDetalleModal({
        title: 'Gastos del día',
        sub: fecha,
        url: `/club/${clubId}/reportes/ingresos-gastos-por-dia/detalle?fecha=${encodeURIComponent(fecha)}&tipo=gastos`,
        columns: [
          { key: 'fecha', label: 'Fecha' },
          { key: 'tipo_gasto', label: 'Tipo' },
          { key: 'responsable', label: 'Responsable' },
          { key: 'descripcion', label: 'Descripción' },
          { key: 'monto', label: 'Monto' }
        ],
        moneyKey: 'monto',
        dateKey: 'fecha'
      });
    }
  });
}

function bindIGDiaToggle() {
  const header = $('toggleIGDia');
  const container = $('igDiaContainer');
  const arrow = $('igDiaArrow');

  if (!header || !container || !arrow) return;
  if (header.dataset.boundToggle === '1') return;

  header.dataset.boundToggle = '1';

  let open = false;

  container.style.display = 'none';
  arrow.textContent = '▶';

  header.addEventListener('click', () => {
    open = !open;

    if (open) {
      container.style.display = '';
      arrow.textContent = '▼';
    } else {
      container.style.display = 'none';
      arrow.textContent = '▶';
    }
  });
}

function bindEVRToggle() {
  const header = $('toggleEVR');
  const container = $('evrContainer');
  const arrow = $('evrArrow');

  if (!header || !container || !arrow) return;
  if (header.dataset.bound === '1') return;

  header.dataset.bound = '1';

  let open = false;

  container.style.display = 'none';
  arrow.textContent = '▶';

  header.addEventListener('click', async () => {
    open = !open;

    if (open) {
      container.style.display = '';
      arrow.textContent = '▼';
      await loadEVRDetalle();
    } else {
      container.style.display = 'none';
      arrow.textContent = '▶';
    }
  });
}


// =============================
// REPORTE: ASISTENCIA A ENTRENAMIENTOS Y PARTIDOS
// =============================
const asistReporteState = {
  anio: new Date().getFullYear(),
  mes: new Date().getMonth() + 1,
  actividad: '',
  actividadAdicional: '',
  categoria: '',
  anioNacimiento: '',
  eventosRaw: [],
  sociosRaw: []
};

// ✅ NUEVO: a diferencia de "Tomar asistencia" (que ofrece todas las
// actividades/categorías configuradas, porque ahí es donde se carga la
// primera asistencia), el REPORTE solo debe ofrecer combinaciones que ya
// tienen algún entrenamiento o partido cargado. Por eso acá se consultan
// endpoints propios (basados en asistencia_eventos), no el catálogo del
// club ni los socios inscriptos. Cache simple para no repetir pedidos al
// ir y venir entre actividades/categorías ya consultadas.
let asistReporteCacheCategoriasPorActividad = new Map();

async function cargarFiltrosAsistReporte() {
  const clubId = getActiveClubId();

  const [rAct, rAdic] = await Promise.all([
    fetchAuth(`/club/${clubId}/reportes/asistencia/actividades-disponibles`),
    fetchAuth(`/club/${clubId}/config/actividades-adicionales`)
  ]);

  asistReporteCacheCategoriasPorActividad = new Map();

  const selAct = $('asistReporteActividad');
  if (selAct) {
    const actividades = rAct.data.actividades || [];
    selAct.innerHTML = actividades.length
      ? '<option value="">Seleccioná...</option>'
      : '<option value="">Todavía no hay asistencias cargadas</option>';
    actividades.forEach(nombre => {
      const opt = document.createElement('option');
      opt.value = nombre;
      opt.textContent = nombre;
      selAct.appendChild(opt);
    });
  }

  const selAdic = $('asistReporteActividadAdicional');
  if (selAdic) {
    selAdic.innerHTML = '<option value="">Ninguna</option>';
    (rAdic.data.actividades || []).forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.nombre;
      opt.textContent = a.nombre;
      selAdic.appendChild(opt);
    });
  }

  // ✅ NUEVO: Categoría y Año arrancan vacíos/deshabilitados; se llenan en
  // cascada según la Actividad (y después la Categoría) elegida.
  asistReporteResetCategoriaSelect('Elegí una actividad primero');
  asistReporteResetAnioSelect('Elegí actividad y categoría');
}

function asistReporteResetCategoriaSelect(placeholder) {
  const sel = $('asistReporteCategoria');
  if (!sel) return;
  sel.innerHTML = `<option value="">${placeholder}</option>`;
  sel.disabled = true;
}

function asistReporteResetAnioSelect(placeholder) {
  const sel = $('asistReporteAnioNacimiento');
  if (!sel) return;
  sel.innerHTML = `<option value="">${placeholder}</option>`;
  sel.disabled = true;
}

// ✅ NUEVO: al elegir Actividad, trae solo las categorías que ya tienen
// algún entrenamiento o partido cargado para esa actividad.
async function asistReporteActualizarCategoriasPorActividad(actividad) {
  asistReporteResetAnioSelect('Elegí actividad y categoría');

  if (!actividad) {
    asistReporteResetCategoriaSelect('Elegí una actividad primero');
    return;
  }

  asistReporteResetCategoriaSelect('Cargando categorías...');

  try {
    const clubId = getActiveClubId();
    let categorias = asistReporteCacheCategoriasPorActividad.get(actividad);
    if (!categorias) {
      const { data } = await fetchAuth(`/club/${clubId}/reportes/asistencia/categorias-disponibles?actividad=${encodeURIComponent(actividad)}`);
      categorias = data.categorias || [];
      asistReporteCacheCategoriasPorActividad.set(actividad, categorias);
    }

    const selCat = $('asistReporteCategoria');
    if (!selCat) return;

    if (!categorias.length) {
      selCat.innerHTML = '<option value="">Sin asistencias cargadas para esta actividad</option>';
      selCat.disabled = true;
      return;
    }

    selCat.innerHTML = '<option value="">Seleccioná...</option>';
    categorias.forEach(nombre => {
      const opt = document.createElement('option');
      opt.value = nombre;
      opt.textContent = nombre;
      selCat.appendChild(opt);
    });
    selCat.disabled = false;
  } catch (e) {
    console.error('❌ categorias-disponibles (reporte)', e);
    asistReporteResetCategoriaSelect('Error al cargar categorías');
  }
}

// ✅ NUEVO: al elegir Categoría (con Actividad ya elegida), trae solo los
// años de nacimiento con los que efectivamente se tomó asistencia para
// esa actividad + categoría (el filtro de año del reporte compara contra
// el valor exacto guardado en el evento, ver matriz-mes en el backend).
async function asistReporteActualizarAniosPorActividadCategoria(actividad, categoria) {
  if (!actividad || !categoria) {
    asistReporteResetAnioSelect('Elegí actividad y categoría');
    return;
  }

  asistReporteResetAnioSelect('Cargando años...');

  try {
    const clubId = getActiveClubId();
    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/asistencia/anios-disponibles?actividad=${encodeURIComponent(actividad)}&categoria=${encodeURIComponent(categoria)}`
    );
    const anios = data.anios || [];

    const selAnio = $('asistReporteAnioNacimiento');
    if (!selAnio) return;
    selAnio.innerHTML = '<option value="">Todos los años</option>';
    anios.forEach(anio => {
      const opt = document.createElement('option');
      opt.value = anio;
      opt.textContent = anio;
      selAnio.appendChild(opt);
    });
    selAnio.disabled = false;
  } catch (e) {
    console.error('❌ anios-disponibles (reporte)', e);
    asistReporteResetAnioSelect('Error al cargar años');
  }
}

function actualizarAsistReporteMesLabel() {
  const el = $('asistReporteMesLabel');
  if (el) el.textContent = `${MESES[asistReporteState.mes - 1]} ${asistReporteState.anio}`;
}

function formatFechaDMY(fechaStr) {
  if (!fechaStr) return '';
  const soloFecha = String(fechaStr).slice(0, 10); // 'YYYY-MM-DD'
  const [y, m, d] = soloFecha.split('-');
  if (!y || !m || !d) return String(fechaStr);
  return `${d}/${m}/${y}`;
}

async function loadAsistReporteMes() {
  actualizarAsistReporteMesLabel();

  // Cada vez que se recarga el mes (cambio de filtro, de mes, etc.)
  // el detalle que estaba mostrado queda obsoleto: lo reseteamos.
  const detalle = $('asistDetalleDia');
  if (detalle) {
    detalle.innerHTML = '<div class="muted small">Hacé clic en la fecha de un entrenamiento o partido (en el encabezado de la tabla) para ver el detalle.</div>';
  }

  const msg = $('asistReporteMsg');
  const cont = $('asistTablaMes');
  const filtroTipoWrap = $('asistFiltroTipoWrap');
  const { actividad, categoria } = asistReporteState;

  if (!actividad || !categoria) {
    if (msg) msg.textContent = 'Seleccioná Actividad y Categoría para ver los entrenamientos/partidos del mes.';
    if (cont) cont.innerHTML = '';
    if (filtroTipoWrap) filtroTipoWrap.style.display = 'none';
    return;
  }

  if (msg) msg.textContent = '';

  const clubId = getActiveClubId();
  const params = new URLSearchParams({
    anio: asistReporteState.anio,
    mes: asistReporteState.mes,
    actividad,
    categoria
  });
  if (asistReporteState.actividadAdicional) {
    params.set('actividadAdicional', asistReporteState.actividadAdicional);
  }
  if (asistReporteState.anioNacimiento) {
    params.set('anioNacimiento', asistReporteState.anioNacimiento);
  }

  const { res, data } = await fetchAuth(`/club/${clubId}/reportes/asistencia/matriz-mes?${params.toString()}`);

  if (!res.ok || !data.ok) {
    if (msg) msg.textContent = data.error || 'Error al cargar los eventos del mes.';
    if (filtroTipoWrap) filtroTipoWrap.style.display = 'none';
    return;
  }

  asistReporteState.eventosRaw = data.eventos || [];
  asistReporteState.sociosRaw = data.socios || [];

  // Nueva búsqueda: reseteamos el filtro de tipo a "mostrar todo".
  const chkEntrenamiento = $('asistFiltroTipoEntrenamiento');
  const chkPartido = $('asistFiltroTipoPartido');
  if (chkEntrenamiento) chkEntrenamiento.checked = false;
  if (chkPartido) chkPartido.checked = false;

  if (filtroTipoWrap) {
    filtroTipoWrap.style.display = asistReporteState.eventosRaw.length ? 'flex' : 'none';
  }

  aplicarFiltroTipoYRenderizar();
}

function aplicarFiltroTipoYRenderizar() {
  const chkEntrenamiento = $('asistFiltroTipoEntrenamiento')?.checked || false;
  const chkPartido = $('asistFiltroTipoPartido')?.checked || false;

  const { eventosRaw, sociosRaw } = asistReporteState;

  // Si ninguno está tildado, se muestra todo. Si hay al menos uno
  // tildado, se muestra solo esos tipos.
  const eventosFiltrados = (!chkEntrenamiento && !chkPartido)
    ? eventosRaw
    : eventosRaw.filter(ev =>
        (chkEntrenamiento && ev.tipo === 'entrenamiento') ||
        (chkPartido && ev.tipo === 'partido')
      );

  const eventoIdsFiltrados = new Set(eventosFiltrados.map(ev => String(ev.id)));

  // Recalculamos las celdas y los totales de cada socio en base a los
  // eventos que quedaron después del filtro (no a los totales originales).
  const sociosFiltrados = sociosRaw
    .map(s => {
      const celdas = {};
      let presentes = 0;
      let ausentes = 0;

      Object.keys(s.celdas).forEach(eventoId => {
        if (!eventoIdsFiltrados.has(String(eventoId))) return;
        celdas[eventoId] = s.celdas[eventoId];
        if (s.celdas[eventoId]) presentes++; else ausentes++;
      });

      return { ...s, celdas, presentes, ausentes };
    })
    .filter(s => Object.keys(s.celdas).length > 0);

  renderAsistTablaMes(eventosFiltrados, sociosFiltrados);
}

function renderAsistTablaMes(eventos, socios) {
  const cont = $('asistTablaMes');
  if (!cont) return;

  if (!eventos.length) {
    cont.innerHTML = '<div class="muted small">No hay entrenamientos ni partidos cargados este mes para esos filtros.</div>';
    return;
  }

  // ✅ iniciales para el avatar circular de cada fila (mismo criterio que
  // el modal de "Tomar asistencia").
  const iniciales = (nombre, apellido) => {
    const a = (apellido || '').trim().charAt(0);
    const n = (nombre || '').trim().charAt(0);
    return (a + n).toUpperCase() || '?';
  };

  const theadFechas = eventos.map(ev => {
    const esPartido = ev.tipo === 'partido';
    return `
      <th class="asist2r-th-fecha" data-id="${ev.id}" title="${esPartido ? 'Partido' : 'Entrenamiento'} · clic para ver detalle">
        <span class="asist2r-dot" style="background:${esPartido ? '#f97316' : '#16a34a'};"></span>${formatFechaDMY(ev.fecha)}
      </th>
    `;
  }).join('');

  const filasSocios = socios.length
    ? socios.map(s => {
        const celdas = eventos.map(ev => {
          const val = s.celdas[ev.id];
          if (val === undefined) return `<td style="text-align:center;" class="muted">—</td>`;
          return val
            ? `<td style="text-align:center;"><span class="asist2r-badge asist2r-badge-ok">✔</span></td>`
            : `<td style="text-align:center;"><span class="asist2r-badge asist2r-badge-no">✘</span></td>`;
        }).join('');

        return `
          <tr>
            <td>
              <div class="asist2r-socio-cell">
                <span class="asist2-avatar">${iniciales(s.nombre, s.apellido)}</span>
                <span>${s.apellido}, ${s.nombre} <span class="muted small">(#${s.numero_socio ?? '-'})</span></span>
              </div>
            </td>
            ${celdas}
            <td style="text-align:center;">
              <span class="asist2r-ratio">
                <span style="color:#16a34a;">${s.presentes}✔</span> / <span style="color:#dc2626;">${s.ausentes}✘</span>
              </span>
            </td>
          </tr>
        `;
      }).join('')
    : `<tr><td colspan="${eventos.length + 2}" class="muted small" style="padding:10px;">Sin socios registrados en estos eventos.</td></tr>`;

  cont.innerHTML = `
    <div class="asist2r-table-wrap">
      <table class="asist2r-table">
        <thead>
          <tr>
            <th>Socio</th>
            ${theadFechas}
            <th style="white-space:nowrap;">Asist./Faltas</th>
          </tr>
        </thead>
        <tbody>
          ${filasSocios}
        </tbody>
      </table>
    </div>
  `;

  cont.querySelectorAll('.asist2r-th-fecha').forEach(th => {
    th.addEventListener('click', () => verDetalleEventoAsistencia(th.dataset.id));
  });
}


// ✅ NUEVO: estado local de edición del detalle de un evento. Todos los
// cambios (quitar socios, agregar socios, cambiar presente/ausente) se
// acumulan acá en memoria y recién se mandan al servidor -en un solo
// pedido- cuando el usuario aprieta "Guardar cambios". Así se pueden
// hacer varios cambios seguidos sin tener que volver a entrar al
// detalle después de cada uno.
let asistDetalleEdit = null;

async function verDetalleEventoAsistencia(eventoId) {
  const cont = $('asistDetalleDia');
  if (!cont) return;
  cont.innerHTML = '<div class="muted small">Cargando...</div>';

  const clubId = getActiveClubId();
  const { res, data } = await fetchAuth(`/club/${clubId}/reportes/asistencia/evento/${eventoId}`);

  if (!res.ok || !data.ok) {
    cont.innerHTML = `<div class="muted small">${data.error || 'Error al cargar el detalle.'}</div>`;
    asistDetalleEdit = null;
    return;
  }

  const { evento, detalle } = data;

  asistDetalleEdit = {
    eventoId,
    evento,
    // _quitar: marcado localmente para sacar (no se borra hasta guardar).
    // _nuevo: agregado localmente en esta edición (todavía no existe en el servidor).
    items: detalle.map(d => ({ ...d, _quitar: false, _nuevo: false })),
    dirty: false
  };

  renderDetalleEventoEdit();
}

function renderDetalleEventoEdit() {
  const cont = $('asistDetalleDia');
  if (!cont || !asistDetalleEdit) return;

  const { eventoId, evento, items, dirty } = asistDetalleEdit;
  const esPartido = evento.tipo === 'partido';

  const iniciales = (nombre, apellido) => {
    const a = (apellido || '').trim().charAt(0);
    const n = (nombre || '').trim().charAt(0);
    return (a + n).toUpperCase() || '?';
  };

  const convocados = items.filter(d => d.origen === 'convocado');
  const invitados = items.filter(d => d.origen === 'invitado');
  const presentes = convocados.filter(d => d.presente);
  const ausentes = convocados.filter(d => !d.presente);
  const presentesActivos = presentes.filter(d => !d._quitar).length;
  const ausentesActivos = ausentes.filter(d => !d._quitar).length;
  const invitadosActivos = invitados.filter(d => !d._quitar).length;

  // ✅ NUEVO: cada fila tiene un botón para marcar/desmarcar a ese socio
  // para quitarlo. Mientras está marcado (tachado) sigue visible por si
  // el usuario se arrepiente ("↺ deshacer"); recién se saca de verdad al
  // guardar los cambios.
  const fila = (d) => `
    <div class="asist2r-detalle-row" style="justify-content:space-between; ${d._quitar ? 'opacity:.5;' : ''}">
      <div style="display:flex; align-items:center; gap:8px; ${d._quitar ? 'text-decoration:line-through;' : ''}">
        <span class="asist2-avatar" style="width:24px; height:24px; font-size:10.5px;">${iniciales(d.nombre, d.apellido)}</span>
        <span>${d.apellido}, ${d.nombre} <span class="muted small">(#${d.numero_socio ?? '-'})</span></span>
        ${d._nuevo ? '<span class="muted small" style="color:#16a34a;"> · nuevo</span>' : ''}
      </div>
      <button type="button" class="asist-toggle-quitar" data-socio-id="${d.socio_id}" title="${d._quitar ? 'Deshacer' : 'Quitar de este evento'}"
              style="border:none; background:none; color:${d._quitar ? '#16a34a' : '#dc2626'}; cursor:pointer; font-size:13px; padding:2px 4px;">${d._quitar ? '↺' : '✕'}</button>
    </div>
  `;

  const filaInvitado = (d) => `
    <div class="asist2r-detalle-row" style="justify-content:space-between; ${d._quitar ? 'opacity:.5;' : ''}">
      <div style="display:flex; align-items:center; gap:8px; ${d._quitar ? 'text-decoration:line-through;' : ''}">
        <span class="asist2-avatar" style="width:24px; height:24px; font-size:10.5px;">${iniciales(d.nombre, d.apellido)}</span>
        <span>${d.apellido}, ${d.nombre} <span class="muted small">(${d.categoria_socio})</span></span>
        ${d._nuevo ? '<span class="muted small" style="color:#16a34a;"> · nuevo</span>' : ''}
      </div>
      <button type="button" class="asist-toggle-quitar" data-socio-id="${d.socio_id}" title="${d._quitar ? 'Deshacer' : 'Quitar de este evento'}"
              style="border:none; background:none; color:${d._quitar ? '#16a34a' : '#dc2626'}; cursor:pointer; font-size:13px; padding:2px 4px;">${d._quitar ? '↺' : '✕'}</button>
    </div>
  `;

  cont.innerHTML = `
    <div class="asist2r-detalle-card">
      <div class="asist2r-detalle-header">
        <div>
          <span class="asist2r-detalle-badge" style="background:${esPartido ? '#fff7ed' : '#f0fdf4'}; color:${esPartido ? '#f97316' : '#16a34a'};">
            ${esPartido ? '🏆 Partido' : '🏋️ Entrenamiento'}
          </span>
          <div class="muted small" style="margin-top:6px;">${evento.actividad}${evento.actividad_adicional ? ' + ' + evento.actividad_adicional : ''} · ${evento.categoria} · ${formatFechaDMY(evento.fecha)}</div>
        </div>
        <button type="button" id="btnAsistEliminarEvento" class="asist2r-btn-danger">🗑 Eliminar</button>
      </div>

      <div class="asist2r-detalle-cols">
        <div>
          <div class="asist2r-detalle-col-title" style="color:#16a34a;">✔ Presentes (${presentesActivos})</div>
          ${presentes.map(fila).join('') || '<div class="muted small">—</div>'}
        </div>
        <div>
          <div class="asist2r-detalle-col-title" style="color:#dc2626;">✘ Ausentes (${ausentesActivos})</div>
          ${ausentes.map(fila).join('') || '<div class="muted small">—</div>'}
        </div>
      </div>

      ${invitados.length ? `
        <div style="margin-top:12px; border-top:1px solid var(--t-border,#eef0f3); padding-top:10px;">
          <div class="asist2r-detalle-col-title">★ Invitados de otra categoría (${invitadosActivos})</div>
          ${invitados.map(filaInvitado).join('')}
        </div>
      ` : ''}

      <div style="border-top:1px solid var(--t-border,#eef0f3); padding-top:10px; margin-top:12px;">
        <div class="asist2r-detalle-col-title">+ Agregar socio que faltó cargar</div>
        <div style="display:flex; gap:8px; margin:6px 0;">
          <input id="asistAgregarSocioInput" type="text" placeholder="Buscar por nombre, apellido o DNI..."
                 style="flex:1; padding:8px 10px; border-radius:9px; border:1px solid var(--t-border,#d1d5db); font-size:13px;" />
          <button type="button" id="btnAsistAgregarSocioBuscar" class="asist2-btn">Buscar</button>
        </div>
        <div id="asistAgregarSocioResultados" class="muted small"></div>
      </div>

      ${dirty ? `
        <div style="display:flex; align-items:center; gap:8px; justify-content:flex-end; margin-top:14px; border-top:1px solid var(--t-border,#eef0f3); padding-top:12px;">
          <span class="muted small" style="margin-right:auto;">Tenés cambios sin guardar</span>
          <button type="button" id="btnAsistDescartarCambios" class="asist2-btn">Descartar cambios</button>
          <button type="button" id="btnAsistGuardarCambios" class="asist2-btn asist2-btn-primary">💾 Guardar cambios</button>
        </div>
      ` : ''}
    </div>
  `;

  $('btnAsistEliminarEvento')?.addEventListener('click', () => eliminarEventoAsistencia(eventoId));
  $('btnAsistAgregarSocioBuscar')?.addEventListener('click', () => buscarSocioParaAgregar());
  $('btnAsistDescartarCambios')?.addEventListener('click', () => verDetalleEventoAsistencia(eventoId));
  $('btnAsistGuardarCambios')?.addEventListener('click', () => guardarCambiosDetalleEvento());
  cont.querySelectorAll('.asist-toggle-quitar').forEach(btn => {
    btn.addEventListener('click', () => toggleQuitarSocio(btn.dataset.socioId));
  });
}

// ✅ NUEVO: marca/desmarca localmente a un socio para quitarlo del
// evento. No pega al servidor hasta "Guardar cambios".
function toggleQuitarSocio(socioId) {
  if (!asistDetalleEdit) return;
  const item = asistDetalleEdit.items.find(d => String(d.socio_id) === String(socioId));
  if (!item) return;
  item._quitar = !item._quitar;
  asistDetalleEdit.dirty = true;
  renderDetalleEventoEdit();
}

async function eliminarEventoAsistencia(eventoId) {
  const confirmado = confirm('¿Seguro que querés eliminar este evento de asistencia? Esta acción no se puede deshacer.');
  if (!confirmado) return;

  const clubId = getActiveClubId();
  const { res, data } = await fetchAuth(`/club/${clubId}/asistencia/${eventoId}`, { method: 'DELETE' });

  if (!res.ok || !data.ok) {
    alert(data.error || 'No se pudo eliminar el evento.');
    return;
  }

  asistDetalleEdit = null;
  $('asistDetalleDia').innerHTML = '<div class="muted small">Evento eliminado. Hacé clic en otro entrenamiento o partido para ver el detalle.</div>';
  await loadAsistReporteMes();
}

async function buscarSocioParaAgregar() {
  const input = $('asistAgregarSocioInput');
  const cont = $('asistAgregarSocioResultados');
  const q = (input?.value || '').trim();
  if (!q || !cont) { if (cont) cont.textContent = ''; return; }

  cont.textContent = 'Buscando...';

  const clubId = getActiveClubId();
  const { res, data } = await fetchAuth(`/club/${clubId}/socios?search=${encodeURIComponent(q)}&activo=1&limit=10`);

  if (!res.ok || !data.ok) {
    cont.textContent = 'Error al buscar socios.';
    return;
  }

  const socios = data.socios || [];
  if (!socios.length) {
    cont.innerHTML = '<div class="muted small">Sin resultados.</div>';
    return;
  }

  cont.innerHTML = socios.map(s => `
    <div style="display:flex; justify-content:space-between; align-items:center; padding:4px 0;">
      <span>${s.apellido}, ${s.nombre} <span class="muted small">(${s.categoria})</span></span>
      <button type="button" class="asist-confirmar-agregar navbtn navbtn--top" data-id="${s.id}" data-nombre="${s.nombre}" data-apellido="${s.apellido}" data-numero="${s.numero_socio ?? ''}" style="padding:2px 8px; font-size:12px;">+ Agregar</button>
    </div>
  `).join('');

  cont.querySelectorAll('.asist-confirmar-agregar').forEach(btn => {
    btn.addEventListener('click', () => agregarSocioLocal({
      id: btn.dataset.id,
      nombre: btn.dataset.nombre,
      apellido: btn.dataset.apellido,
      numero_socio: btn.dataset.numero
    }));
  });
}

// ✅ NUEVO: agrega (o reactiva, o ajusta) un socio en el estado local de
// edición. No pega al servidor hasta "Guardar cambios". Si el socio ya
// estaba cargado en el evento, en vez de tirar error pregunta si se le
// quiere cambiar la condición (presente/ausente).
function agregarSocioLocal(socio) {
  if (!asistDetalleEdit) return;

  const existente = asistDetalleEdit.items.find(d => String(d.socio_id) === String(socio.id));

  if (existente && existente._quitar) {
    // Estaba marcado para quitar en esta misma edición -> se deshace.
    existente._quitar = false;
    asistDetalleEdit.dirty = true;
    renderDetalleEventoEdit();
    return;
  }

  if (existente) {
    const estadoActual = existente.presente ? 'Presente' : 'Ausente';
    const estadoNuevo = existente.presente ? 'Ausente' : 'Presente';
    const cambiar = confirm(`${socio.apellido}, ${socio.nombre} ya está cargado como ${estadoActual}. ¿Querés cambiarlo a ${estadoNuevo}?`);
    if (cambiar) {
      existente.presente = !existente.presente;
      asistDetalleEdit.dirty = true;
      renderDetalleEventoEdit();
    }
    return;
  }

  // No estaba cargado -> se agrega como convocado presente (mismo
  // criterio que ya usaba "agregar socio que faltó cargar"; el origen y
  // la categoría real se recalculan de nuevo en el servidor al guardar).
  asistDetalleEdit.items.push({
    socio_id: socio.id,
    nombre: socio.nombre,
    apellido: socio.apellido,
    numero_socio: socio.numero_socio,
    categoria_socio: asistDetalleEdit.evento.categoria,
    origen: 'convocado',
    presente: true,
    _quitar: false,
    _nuevo: true
  });
  asistDetalleEdit.dirty = true;
  renderDetalleEventoEdit();
}

// ✅ NUEVO: manda TODOS los cambios pendientes (quitar / agregar /
// cambiar presente-ausente) juntos, en un solo pedido al servidor.
async function guardarCambiosDetalleEvento() {
  if (!asistDetalleEdit) return;

  const { eventoId, items } = asistDetalleEdit;

  const quitar = items.filter(d => d._quitar && !d._nuevo).map(d => d.socio_id);
  const agregarOModificar = items
    .filter(d => !d._quitar)
    .map(d => ({ socioId: d.socio_id, presente: !!d.presente }));

  const btn = $('btnAsistGuardarCambios');
  if (btn) { btn.disabled = true; btn.textContent = 'Guardando...'; }

  const clubId = getActiveClubId();
  const { res, data } = await fetchAuth(`/club/${clubId}/asistencia/${eventoId}/detalle`, {
    method: 'PUT',
    json: true,
    body: JSON.stringify({ quitar, agregarOModificar })
  });

  if (!res.ok || !data.ok) {
    alert(data.error || 'No se pudieron guardar los cambios.');
    if (btn) { btn.disabled = false; btn.textContent = '💾 Guardar cambios'; }
    return;
  }

  await verDetalleEventoAsistencia(eventoId);
  await loadAsistReporteMes();
}

async function buscarSocioAsistReporte() {
  const input = $('asistReporteBuscarSocio');
  const cont = $('asistReporteResultadosSocio');
  const q = (input?.value || '').trim();
  if (!q || !cont) { if (cont) cont.textContent = ''; return; }

  cont.textContent = 'Buscando...';
  $('asistReporteHistorialSocio').innerHTML = '';

  const clubId = getActiveClubId();
  const { res, data } = await fetchAuth(`/club/${clubId}/reportes/asistencia/socio?search=${encodeURIComponent(q)}`);

  if (!res.ok || !data.ok) {
    cont.textContent = data.error || 'Error al buscar.';
    return;
  }

  const socios = data.socios || [];
  if (!socios.length) {
    cont.innerHTML = '<div class="muted small">Sin resultados.</div>';
    return;
  }

  cont.innerHTML = socios.map(s => `
    <div class="asist-resultado-socio" data-id="${s.id}" style="cursor:pointer; padding:4px 0; text-decoration:underline;">
      ${s.apellido}, ${s.nombre} <span class="muted small">(${s.categoria} — #${s.numero_socio ?? '-'})</span>
    </div>
  `).join('');

  cont.querySelectorAll('.asist-resultado-socio').forEach(el => {
    el.addEventListener('click', () => cargarHistorialSocioAsistReporte(el.dataset.id));
  });
}

async function cargarHistorialSocioAsistReporte(socioId) {
  const cont = $('asistReporteHistorialSocio');
  if (!cont) return;
  cont.innerHTML = '<div class="muted small">Cargando historial...</div>';

  const clubId = getActiveClubId();
  const { res, data } = await fetchAuth(`/club/${clubId}/reportes/asistencia/socio/${socioId}/historial`);

  if (!res.ok || !data.ok) {
    cont.innerHTML = `<div class="muted small">${data.error || 'Error al cargar historial.'}</div>`;
    return;
  }

  const historial = data.historial || [];
  if (!historial.length) {
    cont.innerHTML = '<div class="muted small">Este socio no tiene asistencias registradas.</div>';
    return;
  }

  cont.innerHTML = `
    <div class="card-table" style="max-height:260px; overflow-y:auto;">
      ${historial.map(h => `
        <div style="display:flex; justify-content:space-between; gap:10px; padding:5px 0; border-bottom:1px solid var(--t-border,#f0f0f0);">
          <span>${formatFechaDMY(h.fecha)} · ${h.tipo === 'partido' ? 'Partido' : 'Entren.'} · ${h.actividad} (${h.categoria})</span>
          <span style="color:${h.presente ? '#16a34a' : '#dc2626'}; font-weight:700;">
            ${h.presente ? '✔ Presente' : '✘ Ausente'}${h.origen === 'invitado' ? ' (invitado)' : ''}
          </span>
        </div>
      `).join('')}
    </div>
  `;
}

function bindAsistenciaReporte() {
  cargarFiltrosAsistReporte().catch(e => console.error('❌ filtros asistencia reporte', e));

  const selActividad = $('asistReporteActividad');
  const selAdic = $('asistReporteActividadAdicional');
  const selCategoria = $('asistReporteCategoria');
  const inputAnio = $('asistReporteAnioNacimiento');
  const chkEntrenamiento = $('asistFiltroTipoEntrenamiento');
  const chkPartido = $('asistFiltroTipoPartido');

  chkEntrenamiento?.addEventListener('change', () => aplicarFiltroTipoYRenderizar());
  chkPartido?.addEventListener('change', () => aplicarFiltroTipoYRenderizar());

  selActividad?.addEventListener('change', () => {
    asistReporteState.actividad = selActividad.value;
    // ✅ NUEVO: la categoría (y el año) quedan obsoletos al cambiar de
    // actividad, así que se resetean acá y se recargan en cascada.
    asistReporteState.categoria = '';
    asistReporteState.anioNacimiento = '';
    asistReporteActualizarCategoriasPorActividad(selActividad.value).catch(e => console.error(e));
    loadAsistReporteMes().catch(e => console.error(e));
  });
  selAdic?.addEventListener('change', () => {
    asistReporteState.actividadAdicional = selAdic.value;
    loadAsistReporteMes().catch(e => console.error(e));
  });
  selCategoria?.addEventListener('change', () => {
    asistReporteState.categoria = selCategoria.value;
    asistReporteState.anioNacimiento = '';
    asistReporteActualizarAniosPorActividadCategoria(asistReporteState.actividad, selCategoria.value).catch(e => console.error(e));
    loadAsistReporteMes().catch(e => console.error(e));
  });
  inputAnio?.addEventListener('change', () => {
    asistReporteState.anioNacimiento = inputAnio.value || '';
    loadAsistReporteMes().catch(e => console.error(e));
  });

  $('btnAsistReporteMesPrev')?.addEventListener('click', () => {
    if (asistReporteState.mes === 1) {
      asistReporteState.mes = 12;
      asistReporteState.anio -= 1;
    } else {
      asistReporteState.mes -= 1;
    }
    loadAsistReporteMes().catch(e => console.error(e));
  });

  $('btnAsistReporteMesNext')?.addEventListener('click', () => {
    if (asistReporteState.mes === 12) {
      asistReporteState.mes = 1;
      asistReporteState.anio += 1;
    } else {
      asistReporteState.mes += 1;
    }
    loadAsistReporteMes().catch(e => console.error(e));
  });

  $('btnAsistReporteBuscarSocio')?.addEventListener('click', () => {
    buscarSocioAsistReporte().catch(e => console.error(e));
  });

  actualizarAsistReporteMesLabel();
}


// =============================
// ✅ INGRESOS POR SOCIO
// Se busca un socio y se listan TODOS sus ingresos: cuotas, otros ingresos
// y compras de tienda.
// =============================
const igSocioState = {
  anio: 'todos',
  socioId: null,
  socioNombre: ''
};

function escHtmlIgSocio(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function loadIngresosSocio() {
  const body = $('igSocioBody');
  if (!body) return;

  // Sin socio elegido: solo la guía para buscar
  if (!igSocioState.socioId) {
    body.innerHTML = `<div class="muted small">Buscá un socio por nombre, DNI o N° para ver todos sus ingresos.</div>`;
    return;
  }

  showLoading(body, 'Cargando...');

  try {
    const clubId = getActiveClubId();
    const anio = igSocioState.anio;

    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/ingresos-por-socio/detalle?socio_id=${encodeURIComponent(igSocioState.socioId)}&anio=${encodeURIComponent(anio)}`
    );
    if (!data || !data.ok) return showError(body, (data && data.error) || 'Error cargando el detalle');

    const s = data.socio || {};
    const nombre = `${s.apellido || ''} ${s.nombre || ''}`.trim() || igSocioState.socioNombre;
    const rows = data.rows || [];
    const periodo = anio === 'todos' ? 'todos los años' : anio;

    const tabla = rows.length
      ? renderTableGeneric({
          columns: [
            { key: 'fecha', label: 'Fecha' },
            { key: 'origen', label: 'Origen' },
            { key: 'descripcion', label: 'Descripción' },
            { key: 'cuenta', label: 'Cuenta' },
            { key: 'monto', label: 'Monto' }
          ],
          rows,
          moneyKey: 'monto',
          dateKey: 'fecha'
        }).html
      : `<div class="muted small">Este socio no tiene ingresos en ${escHtmlIgSocio(periodo)}.</div>`;

    const chips = (data.totales || [])
      .map(t => `<span style="display:inline-block; padding:3px 10px; margin:0 6px 6px 0; border:1px solid var(--t-border,#e5e7eb); border-radius:999px; font-size:12px;">
                   ${escHtmlIgSocio(t.origen)}: <strong>${moneyARS.format(Number(t.total || 0))}</strong>
                 </span>`)
      .join('');

    body.innerHTML = `
      <div style="display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:8px;">
        <div style="font-size:15px;"><strong>${escHtmlIgSocio(nombre)}</strong>${s.numero_socio != null ? ` <span class="muted">(#${escHtmlIgSocio(s.numero_socio)})</span>` : ''}</div>
        <div style="font-size:15px;">Total (${escHtmlIgSocio(periodo)}): <strong>${moneyARS.format(Number(data.total || 0))}</strong></div>
      </div>
      ${chips ? `<div style="margin-bottom:6px;">${chips}</div>` : ''}
      ${tabla}
      <div class="muted small" style="margin-top:6px;">${rows.length} movimientos</div>
    `;
  } catch (e) {
    console.error(e);
    showError(body, 'Error inesperado');
  }
}

function initIngresosSocio() {
  const card = $('card-ingresos-socio');
  if (!card || card.dataset.bound === '1') return;
  card.dataset.bound = '1';

  // Selector de año ("Todos" + últimos 6)
  const selAnio = $('igSocioAnio');
  if (selAnio) {
    const y = new Date().getFullYear();
    let html = `<option value="todos">Todos los años</option>`;
    for (let i = 0; i < 6; i++) html += `<option value="${y - i}">${y - i}</option>`;
    selAnio.innerHTML = html;
    selAnio.value = igSocioState.anio;
    selAnio.addEventListener('change', () => {
      igSocioState.anio = selAnio.value;
      loadIngresosSocio();
    });
  }

  const inp = $('igSocioBuscar');
  const box = $('igSocioSugerencias');
  const btnLimpiar = $('btnIgSocioLimpiar');
  let timer = null;

  // OJO: la clase .hidden no oculta un <div> en este panel; se usa display.
  const cerrar = () => { if (box) { box.style.display = 'none'; box.innerHTML = ''; } };

  const limpiar = () => {
    igSocioState.socioId = null;
    igSocioState.socioNombre = '';
    if (inp) { inp.value = ''; inp.focus(); }
    if (btnLimpiar) btnLimpiar.style.display = 'none';
    cerrar();
    loadIngresosSocio();
  };

  if (btnLimpiar) btnLimpiar.addEventListener('click', limpiar);

  if (inp && box) {
    inp.addEventListener('input', () => {
      const q = inp.value.trim();
      clearTimeout(timer);
      if (q.length < 2) return cerrar();
      timer = setTimeout(async () => {
        try {
          const clubId = getActiveClubId();
          const { data } = await fetchAuth(`/club/${clubId}/socios?search=${encodeURIComponent(q)}&limit=10`);
          const socios = (data && data.socios) || [];
          if (!socios.length) {
            box.innerHTML = `<div class="muted small" style="padding:8px;">No se encontraron socios.</div>`;
          } else {
            box.innerHTML = socios.map(s => {
              const nom = `${s.apellido || ''} ${s.nombre || ''}`.trim();
              return `<button type="button" class="btn btn-secondary" data-id="${escHtmlIgSocio(s.id)}" data-nombre="${escHtmlIgSocio(nom)}"
                        style="display:block; width:100%; text-align:left; margin:3px 0;">
                        ${escHtmlIgSocio(nom)}${s.numero_socio != null ? ` (#${escHtmlIgSocio(s.numero_socio)})` : ''}${s.dni ? ` · DNI ${escHtmlIgSocio(s.dni)}` : ''}
                      </button>`;
            }).join('');
          }
          box.style.display = 'block';
        } catch (e) {
          console.error(e);
          cerrar();
        }
      }, 300);
    });

    box.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-id]');
      if (!b) return;
      igSocioState.socioId = b.dataset.id;
      igSocioState.socioNombre = b.dataset.nombre || '';
      inp.value = igSocioState.socioNombre;
      if (btnLimpiar) btnLimpiar.style.display = '';
      cerrar();
      loadIngresosSocio();
    });

    document.addEventListener('click', (ev) => {
      if (!card.contains(ev.target)) cerrar();
    });
  }

  loadIngresosSocio();
}

// =============================
// ✅ RESULTADO POR ACTIVIDAD Y CATEGORÍA
// Ingresos (cuotas + otros ingresos) vs gastos, agrupados por actividad y,
// adentro, por categoría. Clic en actividad = ver categorías; clic en
// categoría = ver movimientos.
// =============================
const resActState = { anio: String(new Date().getFullYear()) };

function escHtmlResAct(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function resActResultadoHtml(n) {
  const color = n < 0 ? '#b91c1c' : '#16a34a';
  return `<strong style="color:${color};">${moneyARS.format(n)}</strong>`;
}

async function loadResultadoActividad() {
  const body = $('resActBody');
  if (!body) return;

  showLoading(body, 'Cargando...');

  try {
    const clubId = getActiveClubId();
    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/resultado-actividad?anio=${encodeURIComponent(resActState.anio)}`
    );
    if (!data || !data.ok) return showError(body, (data && data.error) || 'Error cargando el reporte');

    const rows = data.rows || [];
    if (!rows.length) {
      body.innerHTML = `<div class="muted small">No hay movimientos para este período.</div>`;
      return;
    }

    // Agrupar por actividad (las filas vienen por actividad + categoría)
    const porActividad = new Map();
    rows.forEach(r => {
      if (!porActividad.has(r.actividad)) porActividad.set(r.actividad, { ingresos: 0, gastos: 0, cats: [] });
      const a = porActividad.get(r.actividad);
      a.ingresos += r.ingresos;
      a.gastos += r.gastos;
      a.cats.push(r);
    });

    let totIng = 0, totGas = 0;
    let html = '';

    Array.from(porActividad.entries()).forEach(([actividad, a], i) => {
      totIng += a.ingresos;
      totGas += a.gastos;
      const aid = `resact_${i}`;

      html += `
        <tr data-resact-act="${escHtmlResAct(actividad)}" data-target="${aid}" style="cursor:pointer; font-weight:700; background: color-mix(in srgb, var(--color-primary) 10%, var(--t-surface, #ffffff));">
          <td><span class="resact-arrow" style="display:inline-block; width:18px;">▶</span>${escHtmlResAct(actividad)}</td>
          <td style="text-align:right;">${moneyARS.format(a.ingresos)}</td>
          <td style="text-align:right;">${moneyARS.format(a.gastos)}</td>
          <td style="text-align:right;">${resActResultadoHtml(a.ingresos - a.gastos)}</td>
        </tr>`;

      a.cats.forEach(c => {
        html += `
        <tr class="resact-cat" data-group="${aid}" data-resact-act="${escHtmlResAct(actividad)}" data-resact-cat="${escHtmlResAct(c.categoria)}" style="cursor:pointer; display:none;">
          <td style="padding-left:34px;">${escHtmlResAct(c.categoria)}</td>
          <td style="text-align:right;">${moneyARS.format(c.ingresos)}</td>
          <td style="text-align:right;">${moneyARS.format(c.gastos)}</td>
          <td style="text-align:right;">${resActResultadoHtml(c.ingresos - c.gastos)}</td>
        </tr>`;
      });
    });

    html += `
      <tr style="border-top:2px solid var(--t-border,#e5e7eb);">
        <td><strong>Total</strong></td>
        <td style="text-align:right;"><strong>${moneyARS.format(totIng)}</strong></td>
        <td style="text-align:right;"><strong>${moneyARS.format(totGas)}</strong></td>
        <td style="text-align:right;">${resActResultadoHtml(totIng - totGas)}</td>
      </tr>`;

    body.innerHTML = `
      <div class="table-wrapper">
        <table class="socios-table" style="font-size:13px;">
          <thead>
            <tr>
              <th>Actividad / Categoría</th>
              <th style="text-align:right;">Ingresos</th>
              <th style="text-align:right;">Gastos</th>
              <th style="text-align:right;">Resultado</th>
            </tr>
          </thead>
          <tbody id="resActTbody">${html}</tbody>
        </table>
      </div>`;
  } catch (e) {
    console.error(e);
    showError(body, 'Error inesperado');
  }
}

async function toggleResActDetalle(tr) {
  const next = tr.nextElementSibling;
  // Si ya está abierto el detalle de esta categoría, lo cierra
  if (next && next.classList.contains('resact-detalle')) {
    next.remove();
    return;
  }

  const det = document.createElement('tr');
  det.className = 'resact-detalle';
  det.innerHTML = `<td colspan="4" style="padding:8px 8px 8px 34px;"><div class="muted small">Cargando...</div></td>`;
  tr.after(det);
  const celda = det.firstElementChild;

  try {
    const clubId = getActiveClubId();
    const { data } = await fetchAuth(
      `/club/${clubId}/reportes/resultado-actividad/detalle` +
      `?anio=${encodeURIComponent(resActState.anio)}` +
      `&actividad=${encodeURIComponent(tr.dataset.resactAct || '')}` +
      `&categoria=${encodeURIComponent(tr.dataset.resactCat || '')}`
    );
    if (!data || !data.ok) {
      celda.innerHTML = `<div class="muted small">${escHtmlResAct((data && data.error) || 'Error cargando el detalle')}</div>`;
      return;
    }

    const rows = (data.rows || []).map(r => ({
      ...r,
      monto: r.tipo === 'Gasto' ? -Math.abs(Number(r.monto || 0)) : Number(r.monto || 0),
      descripcion: escHtmlResAct(r.descripcion),
      origen: escHtmlResAct(r.origen),
      tipo: escHtmlResAct(r.tipo)
    }));

    celda.innerHTML = rows.length
      ? renderTableGeneric({
          columns: [
            { key: 'fecha', label: 'Fecha' },
            { key: 'tipo', label: 'Tipo' },
            { key: 'origen', label: 'Origen' },
            { key: 'descripcion', label: 'Descripción' },
            { key: 'monto', label: 'Monto' }
          ],
          rows,
          moneyKey: 'monto',
          dateKey: 'fecha'
        }).html + `<div class="muted small" style="margin-top:4px;">${rows.length} movimientos (los gastos se muestran en negativo)</div>`
      : `<div class="muted small">Sin movimientos.</div>`;
  } catch (e) {
    console.error(e);
    celda.innerHTML = `<div class="muted small">Error inesperado</div>`;
  }
}

function initResultadoActividad() {
  const card = $('card-resultado-actividad');
  if (!card || card.dataset.bound === '1') return;
  card.dataset.bound = '1';

  // Selector de año (últimos 6 + "Todos")
  const selAnio = $('resActAnio');
  if (selAnio) {
    const y = new Date().getFullYear();
    let html = '';
    for (let i = 0; i < 6; i++) html += `<option value="${y - i}">${y - i}</option>`;
    html += `<option value="todos">Todos los años</option>`;
    selAnio.innerHTML = html;
    selAnio.value = resActState.anio;
    selAnio.addEventListener('change', () => {
      resActState.anio = selAnio.value;
      loadResultadoActividad();
    });
  }

  card.addEventListener('click', (ev) => {
    const tr = ev.target.closest('tr[data-resact-act]');
    if (!tr) return;

    // Fila de actividad: muestra / oculta sus categorías
    if (tr.dataset.target) {
      const gid = tr.dataset.target;
      const filas = card.querySelectorAll(`tr.resact-cat[data-group="${gid}"]`);
      // OJO: la clase .hidden no oculta una fila en este panel; se usa display.
      const abrir = filas.length && filas[0].style.display === 'none';
      filas.forEach(f => {
        f.style.display = abrir ? '' : 'none';
        // Al cerrar la actividad, cierra también los detalles abiertos
        if (!abrir && f.nextElementSibling && f.nextElementSibling.classList.contains('resact-detalle')) {
          f.nextElementSibling.remove();
        }
      });
      const arrow = tr.querySelector('.resact-arrow');
      if (arrow) arrow.textContent = abrir ? '▼' : '▶';
      return;
    }

    // Fila de categoría: muestra / oculta los movimientos
    if (tr.dataset.resactCat !== undefined) {
      toggleResActDetalle(tr);
    }
  });

  loadResultadoActividad();
}

// =============================
// INIT DASHBOARD
// =============================
async function initReportesSection() {

  // =============================
  // ROLES "asistencias" y "profesor": solo ven el reporte de Asistencia
  // =============================
  if (window.__clubRole === 'asistencias' || window.__clubRole === 'profesor') {
    const switchWrap = $('reportesSwitch');
    if (switchWrap) switchWrap.style.display = 'none';

    document.querySelectorAll('.report-finanzas').forEach(el => el.style.display = 'none');
    document.querySelectorAll('.report-socios').forEach(el => el.style.display = 'none');

    const cardAsistencia = $('card-asistencia');
    if (cardAsistencia) cardAsistencia.style.display = '';

    bindAsistenciaReporte();
    return;
  }

  // =============================
  // SWITCH FINANZAS / SOCIOS
  // =============================
  function applyReportesView(mode) {
    const financieros = document.querySelectorAll('.report-finanzas');
    const socios = document.querySelectorAll('.report-socios');

    if (mode === 'finanzas') {
      financieros.forEach(el => el.style.display = '');
      socios.forEach(el => el.style.display = 'none');
    } else {
      financieros.forEach(el => el.style.display = 'none');
      socios.forEach(el => el.style.display = '');
    }
  }

  const btnFin = $('btnSwitchFinanzas');
  const btnSoc = $('btnSwitchSocios');

  if (btnFin && btnSoc) {

    btnFin.addEventListener('click', () => {
      btnFin.classList.remove('btn-secondary');
      btnSoc.classList.add('btn-secondary');
      applyReportesView('finanzas');
    });

    btnSoc.addEventListener('click', () => {
      btnSoc.classList.remove('btn-secondary');
      btnFin.classList.add('btn-secondary');
      applyReportesView('socios');
    });

    // 👉 estado inicial
    applyReportesView('finanzas');
  }

  // =============================
  // PANEL 1 – actividades / categorías
  // =============================
  bindActividadesInteractions();
  await loadActividadesMain();
  // Panel 1 – actividades / categorías
  bindActividadesInteractions();
  await loadActividadesMain();

// Panel 2 – impagos
  bindImpagosInteractions();
  await loadImpagosData(impagosState.anio);

  // Panel – socios logueados en la app
  bindLogueadosInteractions();
  await loadSociosLogueados();

  // Panel 3 – ingresos vs gastos
  bindIGInteractions();
  await loadIGAnual();

  // Export rango IG
  document.getElementById('btnIGExportRange')?.addEventListener('click', (e) => {
    e.preventDefault();
    openExportIGRangeModal();
  });
  document.getElementById('btnIGExportRangeClose')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeExportIGRangeModal();
  });
  document.getElementById('btnIGExportRangeCancel')?.addEventListener('click', (e) => {
    e.preventDefault();
    closeExportIGRangeModal();
  });
  document.getElementById('btnIGExportRangeExcel')?.addEventListener('click', async (e) => {
    e.preventDefault();
    await confirmExportIGRangeExcel();
  });
  document.getElementById('exportIGRangeModal')?.addEventListener('click', (ev) => {
    if (ev.target?.id === 'exportIGRangeModal') closeExportIGRangeModal();
  });

function applyReportesView(mode) {
  const financieros = document.querySelectorAll('.report-finanzas');
  const socios = document.querySelectorAll('.report-socios');

  if (mode === 'finanzas') {
    financieros.forEach(el => el.style.display = '');
    socios.forEach(el => el.style.display = 'none');
  } else {
    financieros.forEach(el => el.style.display = 'none');
    socios.forEach(el => el.style.display = '');
  }
}


  // =============================
  // ABAJO IZQUIERDA – SOCIOS NUEVOS
  // =============================
  await loadNuevos();
  const tablaNuevos = $('tablaNuevos');
  if (tablaNuevos) {
    tablaNuevos.addEventListener('click', (e) => {
      const row = e.target.closest('.row-nuevo');
      if (!row) return;

      const idx = Number(row.dataset.index || '0');
      nuevosState.mesIndex = idx;

      renderNuevos();
      loadNuevosDetalle(idx);
    });
  }

  const btnNPrev = $('btnNuevosMesPrev');
  const btnNNext = $('btnNuevosMesNext');

  if (btnNPrev) {
    btnNPrev.addEventListener('click', () => {
      if (!nuevosState.rows.length) return;
      nuevosState.mesIndex =
        (nuevosState.mesIndex - 1 + nuevosState.rows.length) % nuevosState.rows.length;
      renderNuevos();
    });
  }

  if (btnNNext) {
    btnNNext.addEventListener('click', () => {
      if (!nuevosState.rows.length) return;
      nuevosState.mesIndex =
        (nuevosState.mesIndex + 1) % nuevosState.rows.length;
      renderNuevos();
    });
  }

  // =============================
  // CIERRE MODAL SOCIOS NUEVOS
  // =============================
  const nuevosModal = $('nuevosModal');
  const btnNuevosClose = $('nuevosModalClose');

  if (nuevosModal && btnNuevosClose) {
    btnNuevosClose.addEventListener('click', () => {
      nuevosModal.classList.add('hidden');
    });

    nuevosModal.addEventListener('click', (ev) => {
      if (ev.target === nuevosModal) {
        nuevosModal.classList.add('hidden');
      }
    });
  }

  // =============================
  // ABAJO CENTRO – RANKING
  // =============================
  const btnRankPrev = $('btnRankMesPrev');
  const btnRankNext = $('btnRankMesNext');

  if (btnRankPrev) {
    btnRankPrev.addEventListener('click', () => {
      rankingState.mes = rankingState.mes === 1 ? 12 : rankingState.mes - 1;
      loadRanking();
    });
  }

  if (btnRankNext) {
    btnRankNext.addEventListener('click', () => {
      rankingState.mes = rankingState.mes === 12 ? 1 : rankingState.mes + 1;
      loadRanking();
    });
  }

  loadRanking();
  bindRankingDetalleClicks();

  // =============================
  // FILA 2 CENTRO – INGRESOS VS GASTOS POR RESPONSABLE
  // =============================
  const btnIGRespPrev = $('btnIGRespMesPrev');
  const btnIGRespNext = $('btnIGRespMesNext');

  if (btnIGRespPrev) {
    btnIGRespPrev.addEventListener('click', () => {
      igRespState.mes = igRespState.mes === 1 ? 12 : igRespState.mes - 1;
      loadIGResp();
    });
  }

  if (btnIGRespNext) {
    btnIGRespNext.addEventListener('click', () => {
      igRespState.mes = igRespState.mes === 12 ? 1 : igRespState.mes + 1;
      loadIGResp();
    });
  }

  loadIGResp();
  bindIGRespDetalleClicks();

  // =============================
  // ABAJO DERECHA – CUENTAS
  // =============================
  const btnCPrev = $('btnCuentasMesPrev');
  const btnCNext = $('btnCuentasMesNext');

  if (btnCPrev) {
    btnCPrev.addEventListener('click', () => {
      cuentasState.mes = cuentasState.mes === 1 ? 12 : cuentasState.mes - 1;
      loadCuentas();
    });
  }

  if (btnCNext) {
    btnCNext.addEventListener('click', () => {
      cuentasState.mes = cuentasState.mes === 12 ? 1 : cuentasState.mes + 1;
      loadCuentas();
    });
  }

  loadCuentas();
  bindCuentasDetalleClicks();

  // ✅ NUEVO: Ingresos por socio
  initIngresosSocio();

  // ✅ NUEVO: Resultado por actividad y categoría
  initResultadoActividad();


  // =============================
  // BLOQUE – INGRESOS Y GASTOS POR DÍA
  // =============================
bindIGDiaToggle();

  const btnIGDiaPrev = $('btnIGDiaPrev');
  const btnIGDiaNext = $('btnIGDiaNext');

  if (btnIGDiaPrev) {
    btnIGDiaPrev.addEventListener('click', async () => {
      if (igDiaState.mes === 1) {
        igDiaState.mes = 12;
        igDiaState.anio -= 1;
      } else {
        igDiaState.mes -= 1;
      }
      await loadIngresosGastosDia();
    });
  }

  if (btnIGDiaNext) {
    btnIGDiaNext.addEventListener('click', async () => {
      if (igDiaState.mes === 12) {
        igDiaState.mes = 1;
        igDiaState.anio += 1;
      } else {
        igDiaState.mes += 1;
      }
      await loadIngresosGastosDia();
    });
  }

  await loadIngresosGastosDia();
  bindIGDiaClicks();

  // =============================
// BLOQUE FINAL – ESPERADO VS RECAUDADO
// =============================
const btnEVRPrev = $('btnEVRMesPrev');
const btnEVRNext = $('btnEVRMesNext');

if (btnEVRPrev) {
  btnEVRPrev.addEventListener('click', async () => {
    if (evrState.mes === 1) {
      evrState.mes = 12;
      evrState.anio -= 1;
    } else {
      evrState.mes -= 1;
    }
    await loadEsperadoVsRecaudado();
  });
}

if (btnEVRNext) {
  btnEVRNext.addEventListener('click', async () => {
    if (evrState.mes === 12) {
      evrState.mes = 1;
      evrState.anio += 1;
    } else {
      evrState.mes += 1;
    }
    await loadEsperadoVsRecaudado();
  });
}

// ✅ activar el toggle (la flecha)
bindEVRToggle();

// ✅ cargar resumen inicial
await loadEsperadoVsRecaudado();

// =============================
// REPORTE: ASISTENCIA A ENTRENAMIENTOS Y PARTIDOS
// =============================
bindAsistenciaReporte();

}

window.initReportesSection = initReportesSection;

document.addEventListener('DOMContentLoaded', () => {
  if (document.getElementById('reportes-section')) {
    initReportesSection();
  }
});
})();