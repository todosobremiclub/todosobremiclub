(async function init() {
  // ===============================
  // Helpers auth (JWT token)
  // ===============================
  function getToken() {
    const t = localStorage.getItem('token');
    if (!t) {
      alert('Tu sesión expiró. Iniciá sesión nuevamente.');
      window.location.href = '/admin.html';
      throw new Error('No token');
    }
    return t;
  }

  async function fetchJsonAuth(url, options = {}) {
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

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { ok: false, error: text };
    }

    return { res, data };
  }

  // ===============================
  // API helpers
  // ===============================
  async function fetchMe() {
    const { res, data } = await fetchJsonAuth('/auth/me');
    if (!res.ok || !data.ok) throw new Error(data.error || 'No autorizado');
    return data.user;
  }

  async function fetchClubInfo(clubId) {
    const { res, data } = await fetchJsonAuth(`/club/${clubId}`);
    if (!res.ok || !data.ok) throw new Error(data.error || 'Error cargando club');
    return data.club;
  }

function setupImpersonationBanner() {
  const isImp = localStorage.getItem('impersonated') === '1';
  const banner = document.getElementById('impersonationBanner');
  const nameEl = document.getElementById('impersonationClubName');
  const btnExit = document.getElementById('btnExitImpersonation');

  if (!banner) return;

  if (!isImp) {
    banner.style.display = 'none';
    return;
  }

  const clubName = localStorage.getItem('impersonatedClubName') || '';
  if (nameEl && clubName) nameEl.textContent = `— ${clubName}`;

  banner.style.display = 'flex';

  btnExit?.addEventListener('click', () => {
    const original = localStorage.getItem('token_original');
    if (original) {
      localStorage.setItem('token', original);
    }
    localStorage.removeItem('token_original');
    localStorage.removeItem('impersonated');
    localStorage.removeItem('impersonatedClubName');
    localStorage.removeItem('activeClubId');

    // Volver a Super Admin
    window.location.href = '/superadmin.html';
  });
}

  // ===============================
  // QR (Postulación) - botón global
  // ===============================
  let currentClub = null; // se setea cuando se carga el club seleccionado

  function buildApplyLink(club) {
    const token = club?.apply_token;
    if (!token) return null;
    return `${window.location.origin}/postularse.html?clubId=${encodeURIComponent(club.id)}&t=${encodeURIComponent(token)}`;
  }

  function openQRModal() {
    const modal = document.getElementById('modalQR');
    if (!modal) return;
    modal.classList.remove('hidden');
  }

  function closeQRModal() {
    const modal = document.getElementById('modalQR');
    if (!modal) return;
    modal.classList.add('hidden');
  }

  async function copyTextToClipboard(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }

  function renderQR(link) {
    const qrContainer = document.getElementById('qrContainer');
    const qrLink = document.getElementById('qrLink');
    if (!qrContainer || !qrLink) return;

    qrLink.value = link || '';
    qrContainer.innerHTML = '';

    if (!link) {
      qrContainer.innerHTML = `<div class="muted">No se pudo generar el QR (falta apply_token del club).</div>`;
      return;
    }

    const img = document.createElement('img');
    img.alt = 'QR Postulación';
    img.style.width = '250px';
    img.style.height = '250px';
    img.style.borderRadius = '12px';
    img.style.border = '2px solid var(--color-primary)';
    img.style.background = '#fff';
    img.src = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(link)}`;

    qrContainer.appendChild(img);
  }

  function bindQROnce() {
    const btn = document.getElementById('btnVerQR');
    const modal = document.getElementById('modalQR');
    if (!btn || !modal) return;

    if (btn.dataset.bound === '1') return;
    btn.dataset.bound = '1';

    btn.addEventListener('click', () => {
      if (!currentClub) {
        alert('No hay club activo cargado todavía.');
        return;
      }
      const link = buildApplyLink(currentClub);
      renderQR(link);
      openQRModal();
    });

    document.getElementById('btnCloseQR')?.addEventListener('click', closeQRModal);

    document.getElementById('btnCopyQR')?.addEventListener('click', async () => {
      const link = document.getElementById('qrLink')?.value || '';
      if (!link) return alert('No hay link para copiar.');
      const ok = await copyTextToClipboard(link);
      alert(ok ? '✅ Link copiado' : 'No se pudo copiar el link.');
    });

    modal.addEventListener('click', (ev) => {
      if (ev.target === modal) closeQRModal();
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !modal.classList.contains('hidden')) {
        closeQRModal();
      }
    });
  }

  // ===============================
  // UI helpers
  // ===============================
  function fillSelect(roles) {
    const sel = document.getElementById('clubSelect');
    if (!sel) return;

    sel.innerHTML = '';
    roles.forEach(r => {
      const opt = document.createElement('option');
      opt.value = r.club_id;
      opt.textContent = `${r.club_name} (${r.role})`;
      sel.appendChild(opt);
    });

    const saved = localStorage.getItem('activeClubId');
    if (saved && roles.some(r => String(r.club_id) === String(saved))) {
      sel.value = saved;
    }
  }

  async function applySelected(roles, user) {
    const sel = document.getElementById('clubSelect');
    if (!sel) return;

    const clubId = sel.value;
    const match = roles.find(r => String(r.club_id) === String(clubId));
    if (!match) return;

    localStorage.setItem('activeClubId', match.club_id);

    const meLabel = document.getElementById('meLabel');
    if (meLabel) meLabel.textContent = `Usuario: ${user.email}`;

    const roleBadge = document.getElementById('roleBadge');
    if (roleBadge) roleBadge.textContent = `Rol: ${match.role}`;

// Permisos del rol para este club
const __p = buildPermissions(match.role);
window.__clubPerms = __p;
window.__clubRole = __p.role;
applyNavVisibility(__p);

    let club;
try {
  club = await fetchClubInfo(match.club_id);
} catch (e) {
  // club inexistente o borrado
  localStorage.removeItem('activeClubId');
  alert('El club seleccionado ya no existe.');
  window.location.reload();
  return;
}

currentClub = club; // ✅ guardamos para el QR
window.currentClub = club; // ✅ para el onclick global
bindQROnce(); // (puede quedar, no molesta)

// ✅ NUEVO: el botón "Tienda" del menú solo se muestra si el club tiene
// Tienda Online habilitada (flag que activa el superadmin). Esto se
// evalúa acá (no en applyNavVisibility) porque recién en este punto ya
// tenemos los datos del club recién cargado.
const btnTienda = document.querySelector('[data-section="tienda"]');
if (btnTienda) {
  const perms = window.__clubPerms;
  const puedeVerPorRol = !perms || perms.canAccess('tienda');
  btnTienda.style.display = (club.tienda_habilitada === true && puedeVerPorRol) ? '' : 'none';
}

// ✅ NUEVO: el botón "Recursos" solo se muestra si el club tiene el
// módulo habilitado (flag espacios_habilitado que activa el superadmin).
// También lo usa la Agenda para mostrar el filtro "Recursos".
window.__espaciosHabilitado = club.espacios_habilitado === true;
const btnEspacios = document.querySelector('[data-section="espacios"]');
if (btnEspacios) {
  const perms = window.__clubPerms;
  const puedeVerPorRol = !perms || perms.canAccess('espacios');
  btnEspacios.style.display = (club.espacios_habilitado === true && puedeVerPorRol) ? '' : 'none';
}


    // ===============================
    // Título / info
    // ===============================
    const titleEl = document.getElementById('clubTitle');
    if (titleEl) titleEl.textContent = club.name || 'Panel del Club';
    document.title = club.name ? `${club.name} | Panel de gestión` : 'Panel del Club';

    const infoEl = document.getElementById('clubInfo');
    if (infoEl) {
      infoEl.innerHTML = `${club.name}<br>${club.city || ''} ${club.province || ''}`;
    }

    // ===============================
    // Logo
    // ===============================
    const headerLogo = document.getElementById('clubLogo');
    if (headerLogo) {
  if (club.logo_url) headerLogo.src = club.logo_url;
  else headerLogo.removeAttribute('src');
}

    // ===============================
    // Fondo + COLORES DEL CLUB (THEME)
    // ===============================
    window.__clubActual = club;
    // aplica colores (clásico: tal cual; moderno: paleta calculada + fondo degradé)
    if (window.TSMC_Tema) {
      window.TSMC_Tema.aplicar(club);
    } else {
      const root = document.documentElement;
      root.style.setProperty('--color-primary', club.color_primary || '#2563eb');
      root.style.setProperty('--color-secondary', club.color_secondary || '#1e40af');
      root.style.setProperty('--color-accent', club.color_accent || '#facc15');
    }
    if (window.TSMC_Tema) {
      window.TSMC_Tema.inyectarIconos();
      if (!window.__temaBtnListo) {
        window.__temaBtnListo = true;
        window.TSMC_Tema.iniciarBoton(() => window.__clubActual);
      }
      window.TSMC_Tema.textosBotones();
    }

// ===============================
    // Recargar sección actual
    // ===============================
    if (window.currentSection) {
  const perms = window.__clubPerms;
  if (perms && perms.canAccess(window.currentSection)) loadSection(window.currentSection);
  else loadSection(pickDefaultSection(perms || buildPermissions(match.role)));
}

    // Badge de pendientes al cargar/cambiar club
    window.actualizarBadgePendientes?.();
  }

// ===============================
// PERMISOS POR ROL (cliente)
// ===============================
const ALL_SECTIONS = [
  'socios','pendientes','pagos','gastos',
  'finanzas', // ✅ NUEVO: Ingresos + Gastos en un solo botón del menú
  'noticias','notificaciones','cumples',
  'configuracion','reportes','acceso','tienda', // ✅ NUEVO: Tienda Online
  'espacios' // ✅ NUEVO: Espacios y Clases
];

function normalizeRole(role){
  const r = String(role || '').toLowerCase();
  if (r === 'read' || r === 'readonly' || r === 'solo lectura' || r === 'solo_lectura') return 'solo_lectura';
  if (r === 'comunicacion' || r === 'comunicación' || r === 'comms') return 'comunicacion';
  if (r === 'finanzas' || r === 'finance') return 'finanzas';
  if (r === 'asistencias' || r === 'asistencia') return 'asistencias';
  if (r === 'staff') return 'admin'; // compat: staff se trata como admin
  return r;
}

function buildPermissions(role){
  const r = normalizeRole(role);
  return {
    role: r,
    // Acceso a secciones (qué puede ver)
    canAccess(section){
      if (r === 'comunicacion') return ['noticias','notificaciones','cumples'].includes(section);
      // ✅ NUEVO: el profesor ahora también entra a "Reportes", donde
      // reportes.js lo limita a ver únicamente el reporte de Asistencia
      // (mismo criterio que el rol "asistencias"). Y a "cumples" (la Agenda:
      // actividades del club + cumpleaños de socios), para ver el calendario
      // y cargar sus actividades.
      if (r === 'profesor') return ['socios','noticias','notificaciones','asistencia','reportes','cumples'].includes(section);
      // ✅ FIX: al rol "asistencias" le faltaba esta restricción, así que
      // caía en el "return ALL_SECTIONS" de abajo y veía todos los tabs
      // (Socios, Pendientes, Ingresos, Gastos, Configuración, etc.), aunque
      // no pudiera escribir en ellos. Solo debe poder entrar a "Reportes"
      // (donde reportes.js ya lo limita a ver únicamente el reporte de
      // Asistencia) y a "asistencia" (el modal de Tomar asistencia).
      if (r === 'asistencias') return ['reportes','asistencia'].includes(section);
      // ✅ NUEVO: "Espacios y Clases" solo para admin/staff y solo lectura
      // (finanzas y el resto de los roles no entran).
      if (section === 'espacios') return r === 'admin' || r === 'solo_lectura';
      // ✅ NUEVO: "Informe mensual" solo para admin/staff, solo lectura y finanzas
      // (los demás roles ya salieron más arriba, pero lo dejamos explícito).
      if (section === 'informe-mensual') return r === 'admin' || r === 'solo_lectura' || r === 'finanzas';
      return ALL_SECTIONS.includes(section);
    },
    // Escritura / ejecutar acciones (mutaciones)
    canWrite(section){
      if (r === 'admin') return true;
      if (r === 'finanzas') return ['pagos','gastos','finanzas','reportes'].includes(section);
      if (r === 'comunicacion') return ['noticias','notificaciones','cumples'].includes(section);
      // ✅ 'cumples' agregado: le permite cargar/editar actividades en la
      // Agenda (el botón "Nueva actividad" y el alta por click en el
      // calendario están detrás de canWrite('cumples') en cumples.js).
      if (r === 'profesor') return ['noticias','notificaciones','asistencia','cumples'].includes(section);
      if (r === 'asistencias') return ['asistencia'].includes(section);
      return false; // solo_lectura u otros
    }
  };
}

// Oculta/mostrar botones del menú según canAccess
function applyNavVisibility(perms){
  document.querySelectorAll('[data-section]').forEach(btn => {
    const sec = btn.dataset.section;
    if (!sec) return;

    if (perms.canAccess(sec)) {
      btn.style.display = '';
    } else {
      btn.style.display = 'none';
    }
  });

  // 🔥 FIX adicional: ocultar botones fuera del menú estándar
  const btnAcceso = document.getElementById('btnControlAcceso');
  if (btnAcceso && !perms.canAccess('acceso')) {
    btnAcceso.style.display = 'none';
  }

  // El rol "asistencias" solo carga asistencia y ve el reporte: no
  // necesita el QR de postulación.
  const btnQR = document.getElementById('btnVerQR');
  if (btnQR && perms.role === 'asistencias') {
    btnQR.style.display = 'none';
  }
}

// Sección inicial según rol
function pickDefaultSection(perms){
  if (perms.role === 'asistencias') return 'reportes';
  return (perms.role === 'comunicacion') ? 'noticias' : 'socios';
}

// Guard de mutaciones: bloquea fetch no-GET cuando la sección actual no permite escribir.
// ⚠️ No reemplaza validación en backend, pero evita “ejecutar” desde la UI.
(function wrapFetchOnce(){
  if (window.__tsmcFetchWrapped) return;
  window.__tsmcFetchWrapped = true;

  const _fetch = window.fetch.bind(window);
  window.fetch = async function(input, init){
    try{
      const url = (typeof input === 'string') ? input : (input && input.url) || '';
      const method = String((init && init.method) || 'GET').toUpperCase();
      const isSameOrigin = !/^https?:\/\//i.test(url) || url.startsWith(window.location.origin);

      if (isSameOrigin && method !== 'GET' && method !== 'HEAD'){
const urlStr = String(url || '');
let sec = window.currentSection;

if (urlStr.includes('/noticias')) {
  sec = 'noticias';
}
if (urlStr.includes('/asistencia')) {
  sec = 'asistencia';
}
// 🔒 Verificar un QR del carnet es una lectura (POST solo para no exponer el token en la URL):
// se permite para cualquier rol que vea Control de acceso. El rol lo valida el backend.
if (urlStr.includes('/acceso/verificar')) {
  return _fetch(input, init);
}
        const p = window.__clubPerms;
        if (p && !p.canWrite(sec)){
          const body = JSON.stringify({ ok:false, error:'No autorizado para modificar en esta sección.'});
          return new Response(body, { status: 403, headers: { 'Content-Type':'application/json' } });
        }
      }
    }catch(e){}
    return _fetch(input, init);
  };
})();

  // ===============================
  // CONTROL DE SECCIONES
  // ===============================
  window.currentSection = null;

  async function loadSection(sectionName) {
    const container = document.getElementById('sectionContainer');
    if (!container) return;

    // Ingresos y Gastos ahora viven adentro de "Finanzas" (pestañas). Si alguien
    // pide 'pagos' o 'gastos' directo, se abre Finanzas en esa pestaña.
    if (sectionName === 'pagos' || sectionName === 'gastos') {
      window.__finTabPendiente = sectionName;
      sectionName = 'finanzas';
    }

// Si veníamos de Control de acceso, apagamos cámara antes de cambiar de sección
if (window.currentSection === 'acceso' && window.cleanupAccesoSection) {
  try { window.cleanupAccesoSection(); } catch {}
}

    try {
// Permiso de acceso a la sección
const perms = window.__clubPerms;
if (perms && !perms.canAccess(sectionName)) {
  container.innerHTML = `<div class="muted">⛔ No tenés permiso para acceder a esta sección.</div>`;
  return;
}
      window.currentSection = sectionName;

      const res = await fetch(`/sections/${sectionName}.html?v=20261125-2`);
      if (!res.ok) throw new Error('No se pudo cargar la sección');

      const html = await res.text();
      container.innerHTML = html;

      if (sectionName === 'socios' && window.initSociosSection) {
        await window.initSociosSection();
      }

if (sectionName === 'acceso' && window.initAccesoSection) {
  await window.initAccesoSection();
}


      if (sectionName === 'pendientes' && window.initPendientesSection) {
        await window.initPendientesSection();
      }

      if (sectionName === 'configuracion' && window.initConfiguracionSection) {
        await window.initConfiguracionSection();
      }

      if (sectionName === 'gastos' && window.initGastosSection) {
        await window.initGastosSection();
      }

      if (sectionName === 'cumples' && window.initCumplesSection) {
        await window.initCumplesSection();
      }

      if (sectionName === 'pagos' && window.initPagosSection) {
        await window.initPagosSection();
      }

      if (sectionName === 'reportes' && window.initReportesSection) {
        await window.initReportesSection();
      }

      if (sectionName === 'noticias' && window.initNoticiasSection) {
        await window.initNoticiasSection();
      }
if (sectionName === 'notificaciones' && window.initNotificacionesSection) {
  await window.initNotificacionesSection();
}
if (sectionName === 'tienda' && window.initTiendaSection) { // ✅ NUEVO
  await window.initTiendaSection();
}
if (sectionName === 'informe-mensual' && window.initInformeMensualSection) { // ✅ NUEVO
  await window.initInformeMensualSection();
}
if (sectionName === 'espacios' && window.initEspaciosSection) { // ✅ NUEVO
  await window.initEspaciosSection();
}
if (sectionName === 'finanzas' && window.initFinanzasSection) { // ✅ NUEVO
  await window.initFinanzasSection();
}
    } catch (e) {
      container.innerHTML = `<pre>Error: ${e.message}</pre>`;
    }
  }

  window.loadSection = loadSection;

  // ✅ NUEVO: acceso directo desde el modal de "Tomar asistencia" (y desde
  // cualquier otro lugar que lo necesite) al reporte de Asistencia, sin
  // que el usuario tenga que buscarlo manualmente en el menú de Reportes.
  window.irAReporteAsistencia = async function () {
    document.querySelectorAll('[data-section]').forEach(b => b.classList.remove('active'));
    document.querySelector('[data-section="reportes"]')?.classList.add('active');

    await loadSection('reportes');

    // Pequeño delay: initReportesSection recién termina de armar el DOM
    // de la tarjeta de asistencia después del await de arriba.
    setTimeout(() => {
      // La tarjeta de Asistencia vive en la solapa "Socios" del dashboard
      // de Reportes, que NO es la vista por defecto (arranca en
      // "Finanzas"). Si el rol tiene el switch (admin/finanzas/comunicación),
      // lo clickeamos para asegurarnos de estar parados ahí antes de
      // hacer scroll. Los roles "asistencias"/"profesor" no tienen el
      // switch (ya ven directo la tarjeta de asistencia), así que el click
      // simplemente no encuentra el botón y no hace nada.
      document.getElementById('btnSwitchSocios')?.click();
      document.getElementById('card-asistencia')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  };

  // ===============================
  // INIT GENERAL
  // ===============================
  let user;
  try {
    user = await fetchMe();

setupImpersonationBanner();


    if (!user.roles || user.roles.length === 0) {
      const msgBox = document.getElementById('msgBox');
      if (msgBox) {
        msgBox.className = 'msg err';
        msgBox.textContent = 'Tu usuario no tiene clubes asignados.';
      }
      return;
    }



    if (user.roles.some(r => r.role === 'superadmin')) {
  localStorage.removeItem('activeClubId');
  window.location.href = '/superadmin.html';
  return;
}

    fillSelect(user.roles);

    const clubSelect = document.getElementById('clubSelect');
    if (clubSelect) {
      clubSelect.addEventListener('change', () =>
        applySelected(user.roles, user)
      );
    }

    await applySelected(user.roles, user);

    document.querySelectorAll('[data-section]').forEach(btn => {
  btn.addEventListener('click', () => {

    // quitar activo de todos
    document.querySelectorAll('[data-section]').forEach(b=>{
      b.classList.remove('active');
    });

    // poner activo
    btn.classList.add('active');

    loadSection(btn.dataset.section);
  });
});

    const __secInicial = pickDefaultSection(window.__clubPerms || buildPermissions('admin'));
    document.querySelectorAll('[data-section]').forEach(b => b.classList.toggle('active', b.dataset.section === __secInicial));
    loadSection(__secInicial);
    setInterval(() => window.actualizarBadgePendientes?.(), 60_000);

  } catch (e) {
    console.error(e);
    localStorage.removeItem('token');
    localStorage.removeItem('activeClubId');
    alert('Sesión inválida o expirada.');
    window.location.href = '/admin.html';
  }
})();

// ===============================
// BADGE PENDIENTES
// ===============================
window.actualizarBadgePendientes = async function () {
  try {
    const clubId = localStorage.getItem('activeClubId');
    const token  = localStorage.getItem('token');
    if (!clubId || !token) return;

    const headers = { Authorization: 'Bearer ' + token };

    // Solo cuentan para el badge las transferencias con comprobante ya
    // enviado (estado 'comprobante_subido'), no las recién "iniciadas"
    // (que se crean apenas el socio abre el diálogo, antes de tocar "Enviar").
    const pedidos = [
      fetch(`/club/${clubId}/pendientes`, { headers }),
      fetch(`/club/${clubId}/payments/transfer/pending?estado=comprobante_subido`, { headers })
    ];

    // ✅ NUEVO: si el club tiene Tienda Online habilitada, las reservas de
    // tienda que están esperando que el admin las acepte/rechace también
    // suman al globito de "Pendientes".
    const tiendaHabilitada = window.currentClub?.tienda_habilitada === true;
    if (tiendaHabilitada) {
      pedidos.push(fetch(`/club/${clubId}/tienda/reservas?estado=pendiente`, { headers }));
    }

    // ✅ NUEVO: lo mismo con las reservas de Espacios y Clases pendientes
    // (solo si el módulo está habilitado y el rol tiene acceso a esa sección).
    const espaciosHabilitado = window.currentClub?.espacios_habilitado === true
      && (!window.__clubPerms || window.__clubPerms.canAccess('espacios'));
    if (espaciosHabilitado) {
      pedidos.push(fetch(`/club/${clubId}/espacios/reservas?estado=pendiente`, { headers }));
    }

    const respuestas = await Promise.all(pedidos);
    const [rSocios, rTransfers] = respuestas;
    let idx = 2;
    const rReservasTienda = tiendaHabilitada ? respuestas[idx++] : null;
    const rReservasEspacios = espaciosHabilitado ? respuestas[idx++] : null;

    const [dSocios, dTransfers, dReservasTienda, dReservasEspacios] = await Promise.all([
      rSocios.json().catch(() => ({ items: [] })),
      rTransfers.json().catch(() => ({ items: [] })),
      rReservasTienda ? rReservasTienda.json().catch(() => ({ reservas: [] })) : Promise.resolve({ reservas: [] }),
      rReservasEspacios ? rReservasEspacios.json().catch(() => ({ reservas: [] })) : Promise.resolve({ reservas: [] })
    ]);

    const total =
      (dSocios.items?.length ?? 0) +
      (dTransfers.items?.length ?? 0) +
      (dReservasTienda.reservas?.length ?? 0) +
      (dReservasEspacios.reservas?.length ?? 0);

    const badge = document.getElementById('badgePendientes');
    if (!badge) return;

    if (total > 0) {
      badge.textContent = total;
      badge.style.display = 'inline';
    } else {
      badge.style.display = 'none';
    }
  } catch (e) {
    console.warn('Badge pendientes:', e);
  }
};


// ===============================
// QR GLOBAL – handler directo
// ===============================
window.openClubQR = function () {
  try {
    // ✅ usa el club que ya cargaste al seleccionar
    // (vamos a setear window.currentClub dentro de applySelected)
    if (!window.currentClub) {
      alert('No hay club activo cargado todavía.');
      return;
    }

    const token = window.currentClub.apply_token;
    if (!token) {
      alert('Este club no tiene habilitado el QR de postulación (falta apply_token).');
      return;
    }

    const link =
      `${window.location.origin}/postularse.html?clubId=${encodeURIComponent(window.currentClub.id)}&t=${encodeURIComponent(token)}`;

    const qrContainer = document.getElementById('qrContainer');
    const qrLink = document.getElementById('qrLink');
    const modal = document.getElementById('modalQR');

    if (!qrContainer || !qrLink || !modal) {
      alert('No se pudo abrir el QR (falta el modalQR/qrContainer/qrLink en club.html).');
      return;
    }

    qrLink.value = link;
    qrContainer.innerHTML = '';

    const img = document.createElement('img');
    img.alt = 'QR Postulación';
    img.src = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(link)}`;
    img.style.width = '250px';
    img.style.height = '250px';
    img.style.borderRadius = '12px';
    img.style.border = '2px solid var(--color-primary)';
    img.style.background = '#fff';

    qrContainer.appendChild(img);
    modal.classList.remove('hidden');
  } catch (e) {
    console.error(e);
    alert('Error al generar el QR.');
  }
};