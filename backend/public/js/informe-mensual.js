// public/js/informe-mensual.js
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => '$ ' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
  const pct = (n) => (n === null || n === undefined ? '—' : n + '%');
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const nombrePeriodo = (p) => {
    const [a, m] = String(p).split('-');
    return `${MESES[Number(m) - 1] || m} ${a}`;
  };

  async function api(url, opts = {}) {
    const token = localStorage.getItem('token');
    const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token } });
    let data = null;
    try { data = await res.json(); } catch {}
    return { res, data };
  }

  function card(titulo, valor, nota) {
    return `<div class="im-card"><h4>${esc(titulo)}</h4><div class="im-big">${valor}</div>${nota ? `<div class="im-note">${nota}</div>` : ''}</div>`;
  }

  function bloqueNoDisponible(titulo) {
    return `<div class="im-block"><h3>${esc(titulo)}</h3><div class="im-muted">No se pudo calcular esta parte del informe.</div></div>`;
  }

  // ===============================
  // Detalle en ventana (listados al presionar "Ir")
  // ===============================
  let INF_ACTUAL = null;
  let PERIODO_ACTUAL = '';

  const NOTI_PREFILL_FALTA_PAGO = {
    destino: 'falta_pago',
    titulo: 'Recordatorio de cuota',
    cuerpo: 'Hola! Te recordamos que tenés una cuota pendiente de pago. Podés abonarla en el club. Si ya pagaste, ¡gracias y desestimá este mensaje!',
  };

  function telWa(t) {
    const d = String(t || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.length === 10) return '549' + d;
    if (d.startsWith('0')) return '549' + d.replace(/^0+/, '').replace(/^(\d{2,4})15/, '$1');
    return d;
  }

  function descargarCSV(nombre, cabeceras, filas) {
    const q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const txt = [cabeceras, ...filas].map((r) => r.map(q).join(';')).join('\r\n');
    const blob = new Blob(['﻿' + txt], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = nombre;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function cerrarDetalle() { document.getElementById('imDetalleOverlay')?.remove(); }

  function abrirDetalle(titulo, html, onMount) {
    cerrarDetalle();
    const ov = document.createElement('div');
    ov.id = 'imDetalleOverlay';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.6);z-index:99998;display:flex;align-items:center;justify-content:center;padding:12px;';
    ov.innerHTML = `
      <div role="dialog" aria-modal="true" style="background:#fff;color:#111827;border-radius:14px;max-width:860px;width:100%;max-height:90vh;display:flex;flex-direction:column;box-shadow:0 20px 50px rgba(0,0,0,.3);font-family:Arial,sans-serif;">
        <div style="display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid #e5e7eb;">
          <h3 style="margin:0;font-size:17px;color:#111827;flex:1;">${esc(titulo)}</h3>
          <button type="button" id="imDetalleCerrar" style="border:0;background:#f3f4f6;color:#111827;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:14px;">Cerrar ✕</button>
        </div>
        <div id="imDetalleBody" style="padding:14px 18px;overflow:auto;font-size:14px;line-height:1.5;color:#111827;">${html}</div>
      </div>`;
    document.body.appendChild(ov);
    ov.addEventListener('click', (e) => { if (e.target === ov) cerrarDetalle(); });
    document.getElementById('imDetalleCerrar').addEventListener('click', cerrarDetalle);
    if (onMount) onMount(document.getElementById('imDetalleBody'));
  }

  const TH = 'text-align:left;padding:7px 8px;border-bottom:1px solid #e5e7eb;font-size:12px;color:#6b7280;';
  const TD = 'padding:7px 8px;border-bottom:1px solid #f1f5f9;color:#111827;';

  function tablaSocios(cols, filas) {
    return `<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:14px;">
      <thead><tr>${cols.map((c) => `<th style="${TH}">${esc(c.t)}</th>`).join('')}</tr></thead>
      <tbody>${filas.map((f) => `<tr>${cols.map((c) => `<td style="${TD}">${c.h ? c.h(f) : esc(c.v(f) ?? '—')}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }

  const colWa = { t: 'WhatsApp', h: (f) => {
    const w = telWa(f.telefono);
    return w ? `<a href="https://wa.me/${w}" target="_blank" rel="noopener" style="color:#2563eb;">${esc(f.telefono)}</a>` : '—';
  } };

  function barraAcciones(idCsv, extra) {
    return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;">
      <button type="button" id="${idCsv}" style="border:0;background:#2563eb;color:#fff;border-radius:8px;padding:7px 12px;cursor:pointer;">⬇️ Descargar Excel (CSV)</button>${extra || ''}
    </div>`;
  }

  function sinDatosViejo() {
    return '<p>Este informe se generó antes de esta mejora y no trae el listado. Un administrador puede presionar <b>🔄 Regenerar</b> arriba para completarlo.</p>';
  }

  function detalleMorosos() {
    const m = INF_ACTUAL.morosos;
    const lista = (m && m.listado) || [];
    if (!lista.length) return abrirDetalle('Socios que deben 2 o más cuotas', '<p>Ningún socio debe 2 o más cuotas. 👏</p>');
    abrirDetalle(
      `Socios que deben 2 o más cuotas (${m.deben_2_o_mas})`,
      `<p style="margin:0 0 4px;color:#4b5563;">Ordenados de mayor a menor deuda. Podés contactarlos por WhatsApp desde el teléfono.</p>
       ${barraAcciones('imCsvMorosos')}
       ${tablaSocios([
         { t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad },
         { t: 'Cuotas', v: (f) => f.cuotas_adeudadas }, { t: 'Último pago', v: (f) => f.ultimo_pago }, colWa,
       ], lista)}
       ${m.listado_truncado ? `<p style="color:#6b7280;">Se muestran los ${lista.length} con más deuda.</p>` : ''}`,
      (b) => b.querySelector('#imCsvMorosos').addEventListener('click', () =>
        descargarCSV(`morosos-${PERIODO_ACTUAL}.csv`, ['N°', 'Socio', 'Actividad', 'Cuotas adeudadas', 'Último pago', 'Teléfono'],
          lista.map((f) => [f.numero, f.nombre, f.actividad, f.cuotas_adeudadas, f.ultimo_pago, f.telefono])))
    );
  }

  function detalleSinPagos() {
    const m = INF_ACTUAL.morosos;
    if (!m || !Array.isArray(m.listado_sin_pagos)) return abrirDetalle('Socios sin ningún pago registrado', sinDatosViejo());
    const lista = m.listado_sin_pagos;
    abrirDetalle(
      `Socios sin ningún pago registrado (${m.sin_pagos_registrados})`,
      `<div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 12px;margin-bottom:8px;">
         <b>¿Siguen siendo parte del club?</b><br>
         Estos socios figuran activos pero nunca tuvieron un pago cargado. Si ya no vienen, <b>desactivalos</b> desde la sección Socios (se mantienen en el historial) para que no distorsionen tus números. Si siguen y pagaron, cargales el pago.
       </div>
       ${barraAcciones('imCsvSinPagos', '<button type="button" id="imIrSocios" style="border:0;background:#f3f4f6;color:#111827;border-radius:8px;padding:7px 12px;cursor:pointer;">Ir a Socios</button>')}
       ${tablaSocios([
         { t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad },
         { t: 'Ingresó el', v: (f) => f.fecha_ingreso }, colWa,
       ], lista)}
       ${m.sin_pagos_truncado ? `<p style="color:#6b7280;">Se muestran los primeros ${lista.length}.</p>` : ''}`,
      (b) => {
        b.querySelector('#imCsvSinPagos').addEventListener('click', () =>
          descargarCSV(`sin-pagos-${PERIODO_ACTUAL}.csv`, ['N°', 'Socio', 'Actividad', 'Fecha de ingreso', 'Teléfono'],
            lista.map((f) => [f.numero, f.nombre, f.actividad, f.fecha_ingreso, f.telefono])));
        b.querySelector('#imIrSocios').addEventListener('click', () => {
          cerrarDetalle();
          document.querySelector('[data-section="socios"]')?.click();
        });
      }
    );
  }

  function detalleFaltas() {
    const a = INF_ACTUAL.asistencia;
    if (!a || !Array.isArray(a.socios_con_faltas)) return abrirDetalle('Socios que faltaron', sinDatosViejo());
    const todas = a.socios_con_faltas;
    abrirDetalle(
      `Socios que faltaron (${todas.length})`,
      `<label style="display:flex;gap:6px;align-items:center;margin-bottom:4px;"><input type="checkbox" id="imSolo3"> Mostrar solo los de 3 o más faltas (${a.cant_socios_con_3_o_mas_faltas ?? todas.filter((x) => x.faltas >= 3).length})</label>
       ${barraAcciones('imCsvFaltas')}
       <div id="imTablaFaltas"></div>`,
      (b) => {
        const pintar = () => {
          const filas = b.querySelector('#imSolo3').checked ? todas.filter((x) => x.faltas >= 3) : todas;
          b.querySelector('#imTablaFaltas').innerHTML = filas.length
            ? tablaSocios([
                { t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad },
                { t: 'Faltas', v: (f) => `${f.faltas} de ${f.convocatorias}` }, { t: '% faltas', v: (f) => pct(f.pct_faltas) }, colWa,
              ], filas)
            : '<p>No hay socios con ese criterio.</p>';
        };
        b.querySelector('#imSolo3').addEventListener('change', pintar);
        b.querySelector('#imCsvFaltas').addEventListener('click', () =>
          descargarCSV(`faltas-${PERIODO_ACTUAL}.csv`, ['N°', 'Socio', 'Actividad', 'Faltas', 'Convocatorias', '% faltas', 'Teléfono'],
            todas.map((f) => [f.numero, f.nombre, f.actividad, f.faltas, f.convocatorias, f.pct_faltas, f.telefono])));
        pintar();
        if (todas.length) b.querySelector('#imSolo3').checked = false;
      }
    );
  }

  function detalleApp() {
    const ap = INF_ACTUAL.app;
    if (!ap || !Array.isArray(ap.listado_nunca)) return abrirDetalle('Uso de la app del socio', sinDatosViejo());
    const colsIng = [
      { t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad },
      { t: 'Último ingreso', v: (f) => f.ultimo_ingreso }, colWa,
    ];
    const colsNun = colsIng.filter((c) => c.t !== 'Último ingreso');
    abrirDetalle(
      'Uso de la app del socio',
      `<p style="margin:0 0 8px;">Ingresaron alguna vez: <b>${ap.ingresaron_alguna_vez}</b> de ${ap.socios_activos} (${pct(ap.pct_alguna_vez)}) · últimos 30 días: <b>${ap.ingresaron_ultimos_30_dias}</b> (${pct(ap.pct_30_dias)}) · últimos 90 días: <b>${ap.ingresaron_ultimos_90_dias}</b> · nunca ingresaron: <b>${ap.nunca_ingresaron}</b>.</p>
       <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:10px 12px;margin-bottom:12px;">
         <b>💡 Buenas prácticas para que usen la app</b>
         <ul style="margin:6px 0 0 18px;padding:0;">
           <li>Avisá en cada entrenamiento o reunión que el carnet, los recibos y las novedades están en la app; pedí que la descarguen ahí mismo.</li>
           <li>Pegá un cartel con el código QR de descarga en la entrada del club y en el vestuario.</li>
           <li>Mandá una notificación de bienvenida a los socios que nunca ingresaron, con el paso a paso para descargarla e ingresar.</li>
           <li>Usá la app como canal oficial: publicá ahí noticias, horarios y cambios de cancha, no solo por WhatsApp.</li>
           <li>Pedí a los profes o delegados que ayuden a instalarla a las familias en la primera semana.</li>
           <li>Enviá notificaciones útiles y no más de 1 o 2 por semana, para que no las silencien.</li>
         </ul>
       </div>
       <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
         <button type="button" class="imTabApp" data-t="nunca" style="border:0;background:#2563eb;color:#fff;border-radius:8px;padding:7px 12px;cursor:pointer;">Nunca ingresaron (${ap.nunca_ingresaron})</button>
         <button type="button" class="imTabApp" data-t="ing" style="border:0;background:#f3f4f6;color:#111827;border-radius:8px;padding:7px 12px;cursor:pointer;">Ya ingresaron (${ap.ingresaron_alguna_vez})</button>
         <button type="button" id="imCsvApp" style="border:0;background:#f3f4f6;color:#111827;border-radius:8px;padding:7px 12px;cursor:pointer;">⬇️ Descargar lista (CSV)</button>
       </div>
       <div id="imTablaApp"></div>`,
      (b) => {
        let tab = 'nunca';
        const pintar = () => {
          b.querySelectorAll('.imTabApp').forEach((x) => {
            const on = x.dataset.t === tab;
            x.style.background = on ? '#2563eb' : '#f3f4f6';
            x.style.color = on ? '#fff' : '#111827';
          });
          const filas = tab === 'nunca' ? ap.listado_nunca : ap.listado_ingresaron;
          const trunc = tab === 'nunca' ? ap.listado_nunca_truncado : ap.listado_ingresaron_truncado;
          b.querySelector('#imTablaApp').innerHTML =
            (filas.length ? tablaSocios(tab === 'nunca' ? colsNun : colsIng, filas) : '<p>No hay socios en esta lista.</p>') +
            (trunc ? `<p style="color:#6b7280;">Se muestran los primeros ${filas.length}.</p>` : '');
        };
        b.querySelectorAll('.imTabApp').forEach((x) => x.addEventListener('click', () => { tab = x.dataset.t; pintar(); }));
        b.querySelector('#imCsvApp').addEventListener('click', () => {
          const filas = tab === 'nunca' ? ap.listado_nunca : ap.listado_ingresaron;
          descargarCSV(`app-${tab === 'nunca' ? 'nunca-ingresaron' : 'ya-ingresaron'}-${PERIODO_ACTUAL}.csv`,
            ['N°', 'Socio', 'Actividad', 'Último ingreso', 'Teléfono'],
            filas.map((f) => [f.numero, f.nombre, f.actividad, f.ultimo_ingreso || '', f.telefono]));
        });
        pintar();
      }
    );
  }

  const ETQ_FALTAN = { telefono: 'Teléfono', email: 'Mail', foto: 'Foto', nacimiento: 'Fecha de nac.' };

  function detalleAltasBajas() {
    const s = INF_ACTUAL.socios;
    if (!s || s.bajas_mes === null || s.bajas_mes === undefined) {
      return abrirDetalle('Altas y bajas', '<p>Todavía no hay registro de bajas para este informe. Un administrador puede presionar <b>🔄 Regenerar</b> una vez aplicada la actualización de la base.</p>');
    }
    const tabla2 = (filas, vacio) => (filas.length
      ? tablaSocios([{ t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad }, { t: 'Fecha', v: (f) => f.fecha }], filas)
      : `<p style="color:#6b7280;">${vacio}</p>`);
    abrirDetalle(
      'Altas y bajas del mes',
      `<p style="margin:0 0 8px;">Altas: <b>${s.altas_mes}</b> · Bajas: <b>${s.bajas_mes}</b> · Saldo: <b>${s.saldo_mes > 0 ? '+' : ''}${s.saldo_mes}</b></p>
       <h4 style="margin:12px 0 4px;color:#111827;">Bajas (socios desactivados)</h4>${tabla2(s.listado_bajas || [], 'No hubo bajas este mes.')}
       <h4 style="margin:14px 0 4px;color:#111827;">Altas</h4>${tabla2(s.listado_altas || [], 'No hubo altas este mes.')}
       <p style="color:#6b7280;font-size:12px;margin-top:10px;">La fecha de baja se registra desde que se aplicó esta mejora; en los socios que ya estaban inactivos es aproximada.</p>`
    );
  }

  function detalleIncompletos() {
    const d = INF_ACTUAL.datos_incompletos;
    if (!d) return abrirDetalle('Datos incompletos', sinDatosViejo());
    const lista = d.listado || [];
    abrirDetalle(
      `Socios con datos incompletos (${d.con_algun_faltante})`,
      `<p style="margin:0 0 4px;">Sin teléfono: <b>${d.sin_telefono}</b> · sin mail: <b>${d.sin_email}</b> · sin foto: <b>${d.sin_foto}</b> · sin fecha de nacimiento: <b>${d.sin_nacimiento}</b>.</p>
       <p style="margin:0 0 4px;color:#4b5563;">Sin teléfono no llega WhatsApp y sin foto el carnet queda incompleto. Podés completarlos desde la sección Socios, o pedirles que actualicen sus datos desde el formulario del club.</p>
       <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;"><select id="imFiltroInc" style="padding:6px 8px;border:1px solid #d1d5db;border-radius:8px;background:#fff;color:#111827;">
         <option value="">Todos los que tienen algo sin cargar</option><option value="telefono">Solo sin teléfono</option><option value="email">Solo sin mail</option><option value="foto">Solo sin foto</option><option value="nacimiento">Solo sin fecha de nacimiento</option></select>
         <button type="button" id="imCsvInc" style="border:0;background:#2563eb;color:#fff;border-radius:8px;padding:7px 12px;cursor:pointer;">⬇️ Descargar Excel (CSV)</button>
         <button type="button" id="imIrSociosInc" style="border:0;background:#f3f4f6;color:#111827;border-radius:8px;padding:7px 12px;cursor:pointer;">Ir a Socios</button></div>
       <div id="imTablaInc"></div>
       ${d.listado_truncado ? `<p style="color:#6b7280;">Se muestran los primeros ${lista.length}.</p>` : ''}`,
      (b) => {
        const filtrar = () => {
          const k = b.querySelector('#imFiltroInc').value;
          return k ? lista.filter((f) => f.faltan.includes(k)) : lista;
        };
        const pintar = () => {
          const filas = filtrar();
          b.querySelector('#imTablaInc').innerHTML = filas.length
            ? tablaSocios([{ t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad }, { t: 'Falta cargar', v: (f) => f.faltan.map((x) => ETQ_FALTAN[x] || x).join(', ') }], filas)
            : '<p>No hay socios con ese criterio.</p>';
        };
        b.querySelector('#imFiltroInc').addEventListener('change', pintar);
        b.querySelector('#imCsvInc').addEventListener('click', () =>
          descargarCSV(`datos-incompletos-${PERIODO_ACTUAL}.csv`, ['N°', 'Socio', 'Actividad', 'Falta cargar', 'Teléfono'],
            filtrar().map((f) => [f.numero, f.nombre, f.actividad, f.faltan.map((x) => ETQ_FALTAN[x] || x).join(', '), f.telefono])));
        b.querySelector('#imIrSociosInc').addEventListener('click', () => { cerrarDetalle(); document.querySelector('[data-section="socios"]')?.click(); });
        pintar();
      }
    );
  }

  function detallePush() {
    const al = INF_ACTUAL.alcance_push;
    if (!al) return abrirDetalle('Alcance de las notificaciones', sinDatosViejo());
    const lista = al.listado_sin_push || [];
    const env = al.envios_mes;
    abrirDetalle(
      'Alcance de las notificaciones',
      `<p style="margin:0 0 8px;"><b>${al.con_push}</b> de ${al.socios_activos} socios activos (${pct(al.pct_con_push)}) tienen un celular registrado para recibir notificaciones; <b>${al.vistos_30_dias}</b> abrieron la app en los últimos 30 días.</p>
       ${env && env.total > 0 ? `<p style="margin:0 0 8px;">Notificaciones del mes: se enviaron a <b>${env.ok}</b> de ${env.total} celulares registrados.</p>` : ''}
       <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:10px 12px;margin-bottom:10px;">
         Los socios que no aparecen como registrados <b>no se enteran de lo que mandás por la app</b>. El celular se registra cuando el socio inicia sesión en la versión más nueva de la app. Pedile que la actualice y abra, y mientras tanto avisale por WhatsApp.
       </div>
       <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;"><button type="button" id="imCsvPush" style="border:0;background:#2563eb;color:#fff;border-radius:8px;padding:7px 12px;cursor:pointer;">⬇️ Descargar lista (CSV)</button></div>
       <h4 style="margin:6px 0;color:#111827;">Socios sin celular registrado (${al.sin_push})</h4>
       ${lista.length ? tablaSocios([{ t: 'N°', v: (f) => f.numero }, { t: 'Socio', v: (f) => f.nombre }, { t: 'Actividad', v: (f) => f.actividad }, colWa], lista) : '<p>Todos los socios tienen un celular registrado. 👏</p>'}
       ${al.sin_push_truncado ? `<p style="color:#6b7280;">Se muestran los primeros ${lista.length}.</p>` : ''}`,
      (b) => b.querySelector('#imCsvPush').addEventListener('click', () =>
        descargarCSV(`sin-notificaciones-${PERIODO_ACTUAL}.csv`, ['N°', 'Socio', 'Actividad', 'Teléfono'], lista.map((f) => [f.numero, f.nombre, f.actividad, f.telefono])))
    );
  }

  function irANotiFaltaPago() {
    window.__notiPrefill = { ...NOTI_PREFILL_FALTA_PAGO };
    document.querySelector('[data-section="notificaciones"]')?.click();
  }

  function ejecutarAccion(accion) {
    if (accion === 'noti_falta_pago') return irANotiFaltaPago();
    if (accion === 'detalle:morosos') return detalleMorosos();
    if (accion === 'detalle:sin_pagos') return detalleSinPagos();
    if (accion === 'detalle:faltas') return detalleFaltas();
    if (accion === 'detalle:app') return detalleApp();
    if (accion === 'detalle:altas_bajas') return detalleAltasBajas();
    if (accion === 'detalle:incompletos') return detalleIncompletos();
    if (accion === 'detalle:push') return detallePush();
  }

  function botonAlerta(a) {
    const puedeNoti = !!window.__clubPerms?.canWrite?.('notificaciones');
    if (a.accion && a.accion.tipo === 'detalle') {
      return `<button class="btn" data-accion="detalle:${esc(a.accion.clave)}">Ir</button>`;
    }
    if (a.accion && a.accion.tipo === 'noti_falta_pago') {
      return puedeNoti ? `<button class="btn" data-accion="noti_falta_pago">Ir</button>` : '';
    }
    // informes viejos (sin "accion"): se mantiene el comportamiento anterior
    return a.seccion ? `<button class="btn" data-ir="${esc(a.seccion)}">Ir</button>` : '';
  }

  function render(inf, clubId) {
    INF_ACTUAL = inf;
    PERIODO_ACTUAL = inf.periodo || '';
    const out = [];

    if (inf.parcial) {
      out.push(`<p><span class="im-badge">Mes en curso: datos hasta hoy</span></p>`);
    }

    // Alertas
    if (inf.alertas && inf.alertas.length) {
      out.push(`<div class="im-block"><h3>🚨 Para tener en cuenta</h3>${inf.alertas.map((a) => `
        <div class="im-alert ${esc(a.nivel)}"><span>${esc(a.texto)}</span>
        ${botonAlerta(a)}</div>`).join('')}</div>`);
    } else {
      out.push(`<div class="im-block"><h3>✅ Sin alertas</h3><div class="im-muted">No hay nada puntual para destacar este mes.</div></div>`);
    }

    // Resumen
    const s = inf.socios, f = inf.finanzas, m = inf.morosos, ap = inf.app;
    out.push('<div class="im-grid">' + [
      s ? card('Socios activos', s.activos, `${s.altas_mes} alta(s)${s.bajas_mes !== null && s.bajas_mes !== undefined ? ` · ${s.bajas_mes} baja(s) · saldo ${s.saldo_mes > 0 ? '+' : ''}${s.saldo_mes}` : ' este mes'}`) : '',
      f ? card('Cuotas cobradas', money(f.cuotas_cobradas), f.variacion_cuotas_pct !== null ? `${f.variacion_cuotas_pct > 0 ? '+' : ''}${f.variacion_cuotas_pct}% vs mes anterior` : `${f.cuotas_cantidad} pago(s)`) : '',
      f ? card('Resultado del mes', money(f.resultado), `Ingresos ${money(f.ingresos_totales)} − gastos ${money(f.gastos)}`) : '',
      m ? card('Deben 2 o más cuotas', m.deben_2_o_mas, `${pct(m.pct_al_dia)} de los socios con pagos está al día`) : '',
      ap ? card('Usaron la app (30 días)', pct(ap.pct_30_dias), `${ap.ingresaron_ultimos_30_dias} de ${ap.socios_activos} socios`) : '',
    ].join('') + '</div>');

    // Morosos
    if (m) {
      const filas = m.listado.map((x) => `<tr><td>${esc(x.numero)}</td><td>${esc(x.nombre)}</td><td>${esc(x.actividad || '—')}</td><td>${x.cuotas_adeudadas}</td><td>${esc(x.ultimo_pago || '—')}</td><td>${esc(x.telefono || '—')}</td></tr>`).join('');
      out.push(`<div class="im-block"><h3>💰 Socios con deuda</h3>
        <p class="im-muted">Al día: <b>${m.al_dia}</b> · Deben 1 cuota: <b>${m.debe_1_cuota}</b> · Deben 2 o más: <b>${m.deben_2_o_mas}</b> (3 o más: ${m.deben_3_o_mas}) · Sin pagos registrados: <b>${m.sin_pagos_registrados}</b>.<br>No se cuentan becados ni socios de actividades por clases.</p>
        ${m.listado.length ? `<details class="im-desplegable"><summary>Ver el listado de los ${m.listado.length} socios que deben 2 o más cuotas</summary><div style="overflow:auto"><table><thead><tr><th>N°</th><th>Socio</th><th>Actividad</th><th>Cuotas</th><th>Último pago</th><th>Teléfono</th></tr></thead><tbody>${filas}</tbody></table></div>${m.listado_truncado ? `<p class="im-muted">Se muestran los ${m.listado.length} con más deuda.</p>` : ''}</details>` : '<p class="im-muted">Ningún socio debe 2 o más cuotas. 👏</p>'}
      </div>`);
    } else out.push(bloqueNoDisponible('Socios con deuda'));

    // Asistencia
    const a = inf.asistencia;
    if (a) {
      out.push(`<div class="im-block"><h3>🏃 Asistencia</h3>
        ${a.eventos === 0 ? '<p class="im-muted">No se registró asistencia este mes.</p>' : `
        <p class="im-muted"><b>${a.eventos}</b> evento(s) (${a.entrenamientos} entrenamientos, ${a.partidos} partidos) · asistencia general <b>${pct(a.pct_asistencia)}</b> · promedio de <b>${a.promedio_presentes_por_evento}</b> presentes por evento.</p>
        ${a.por_actividad.length ? `<table><thead><tr><th>Actividad</th><th>Eventos</th><th>Asistencia</th></tr></thead><tbody>${a.por_actividad.map((x) => `<tr><td>${esc(x.actividad)}</td><td>${x.eventos}</td><td>${pct(x.pct_asistencia)}</td></tr>`).join('')}</tbody></table>` : ''}
        ${(a.cant_socios_con_faltas ?? a.socios_con_3_o_mas_faltas.length) > 0 ? `<p style="margin-top:12px"><b>${a.cant_socios_con_faltas ?? a.socios_con_3_o_mas_faltas.length}</b> socio(s) faltaron al menos una vez${a.cant_socios_con_3_o_mas_faltas !== undefined ? ` (${a.cant_socios_con_3_o_mas_faltas} con 3 o más)` : ''}. <button class="btn" data-detalle="faltas">Ver quiénes faltaron</button></p>` : ''}`}
      </div>`);
    } else out.push(bloqueNoDisponible('Asistencia'));

    // Comunicación
    const c = inf.comunicacion;
    if (c) {
      out.push(`<div class="im-block"><h3>📣 Comunicación</h3>
        <p class="im-muted">Noticias publicadas: <b>${c.noticias_publicadas}</b> · Notificaciones enviadas: <b>${c.notificaciones_enviadas}</b>${c.whatsapp ? ` · WhatsApp: <b>${c.whatsapp.mensajes}</b> enviados, <b>${pct(c.whatsapp.pct_leidos)}</b> leídos, ${c.whatsapp.fallidos} fallidos` : ''}.</p>
        ${c.titulos_noticias.length ? `<ul>${c.titulos_noticias.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      </div>`);
    } else out.push(bloqueNoDisponible('Comunicación'));

    // App
    if (ap) {
      out.push(`<div class="im-block"><h3>📱 App del socio</h3>
        <p class="im-muted">Ingresaron alguna vez: <b>${ap.ingresaron_alguna_vez}</b> de ${ap.socios_activos} (${pct(ap.pct_alguna_vez)}) · últimos 30 días: <b>${ap.ingresaron_ultimos_30_dias}</b> · últimos 90 días: <b>${ap.ingresaron_ultimos_90_dias}</b> · nunca ingresaron: <b>${ap.nunca_ingresaron}</b>.
        ${inf.app_variacion_pct_30d !== null && inf.app_variacion_pct_30d !== undefined ? `<br>Variación contra el informe anterior: <b>${inf.app_variacion_pct_30d > 0 ? '+' : ''}${inf.app_variacion_pct_30d} puntos</b>.` : ''}</p>
        <div class="im-bar"><span style="width:${ap.pct_30_dias || 0}%"></span></div>
        <p style="margin-top:10px"><button class="btn" data-detalle="app">Ver listado y recomendaciones</button></p>
      </div>`);
    } else out.push(bloqueNoDisponible('App del socio'));

    // Altas y bajas / datos incompletos / alcance de notificaciones
    const di = inf.datos_incompletos, al = inf.alcance_push;
    if (s && s.bajas_mes !== null && s.bajas_mes !== undefined) {
      out.push(`<div class="im-block"><h3>👥 Altas y bajas</h3>
        <p class="im-muted">Altas: <b>${s.altas_mes}</b> · Bajas: <b>${s.bajas_mes}</b> · Saldo del mes: <b>${s.saldo_mes > 0 ? '+' : ''}${s.saldo_mes}</b>. <button class="btn" data-detalle="altas_bajas">Ver quiénes</button></p></div>`);
    }
    if (di) {
      out.push(`<div class="im-block"><h3>🧾 Datos de los socios</h3>
        <p class="im-muted"><b>${di.con_algun_faltante}</b> de ${di.total_activos} socios activos tienen algo sin cargar: sin teléfono <b>${di.sin_telefono}</b> · sin mail <b>${di.sin_email}</b> · sin foto <b>${di.sin_foto}</b> · sin fecha de nacimiento <b>${di.sin_nacimiento}</b>.
        ${di.con_algun_faltante ? '<button class="btn" data-detalle="incompletos">Ver listado</button>' : ''}</p></div>`);
    }
    if (al) {
      out.push(`<div class="im-block"><h3>🔔 Alcance de las notificaciones</h3>
        <p class="im-muted"><b>${al.con_push}</b> de ${al.socios_activos} socios activos (${pct(al.pct_con_push)}) tienen un celular registrado para recibirlas.
        <button class="btn" data-detalle="push">Ver quiénes no</button></p>
        <div class="im-bar"><span style="width:${al.pct_con_push || 0}%"></span></div></div>`);
    }

    // Panel
    const p = inf.panel;
    if (p) {
      out.push(`<div class="im-block"><h3>🖥️ Uso del panel</h3>
        <p class="im-muted"><b>${p.acciones}</b> acción(es) de carga o edición en <b>${p.dias_activos}</b> día(s), por <b>${p.usuarios_activos}</b> usuario(s).</p>
        ${p.secciones.length ? `<p class="im-muted">Secciones más usadas: ${p.secciones.map((x) => `${esc(x.seccion)} (${x.acciones})`).join(', ')}.</p>` : ''}
      </div>`);
    }

    $('imContenido').innerHTML = out.join('');
    $('imContenido').querySelectorAll('[data-ir]').forEach((b) => {
      b.addEventListener('click', () => document.querySelector(`[data-section="${b.dataset.ir}"]`)?.click());
    });
    $('imContenido').querySelectorAll('[data-accion]').forEach((b) => {
      b.addEventListener('click', () => ejecutarAccion(b.dataset.accion));
    });
    $('imContenido').querySelectorAll('[data-detalle]').forEach((b) => {
      b.addEventListener('click', () => ejecutarAccion('detalle:' + b.dataset.detalle));
    });
  }

  window.initInformeMensualSection = async function () {
    const clubId = localStorage.getItem('activeClubId');
    const sel = $('imPeriodo');
    const base = `/club/${clubId}/informes-mensuales`;
    const puedeRegenerar = window.__clubPerms?.canWrite?.('reportes') && window.__clubPerms?.role === 'admin';

    async function cargar(valor) {
      $('imEstado').textContent = 'Cargando…';
      $('imContenido').innerHTML = '';
      $('imRegenerar').style.display = puedeRegenerar && valor !== 'actual' ? '' : 'none';
      const { res, data } = await api(`${base}/${valor}`);
      if (!res.ok || !data?.ok) {
        $('imEstado').textContent = data?.error || 'No se pudo cargar el informe.';
        return;
      }
      $('imEstado').textContent = data.generado_at ? `Generado el ${new Date(data.generado_at).toLocaleString('es-AR')}` : '';
      render(data.informe, clubId);
    }

    const { res, data } = await api(base);
    if (!res.ok || !data?.ok) {
      $('imEstado').textContent = data?.error || 'No se pudo cargar el listado.';
      return;
    }
    sel.innerHTML = `<option value="actual">Mes en curso (${esc(nombrePeriodo(data.periodo_actual))})</option>` +
      data.informes.map((i) => `<option value="${esc(i.periodo)}">${esc(nombrePeriodo(i.periodo))}</option>`).join('');
    sel.addEventListener('change', () => cargar(sel.value));
    $('imImprimir').addEventListener('click', () => window.print());
    $('imPdf')?.addEventListener('click', async () => {
      const btn = $('imPdf');
      const orig = btn.textContent;
      btn.disabled = true; btn.textContent = 'Generando…';
      try {
        const token = localStorage.getItem('token');
        const res = await fetch(`${base}/${sel.value}/pdf`, { headers: { Authorization: 'Bearer ' + token } });
        if (!res.ok) throw new Error('No se pudo generar el PDF');
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `informe-${sel.value === 'actual' ? 'mes-en-curso' : sel.value}.pdf`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
      } catch (e) {
        alert(e.message || 'No se pudo descargar el PDF');
      } finally {
        btn.disabled = false; btn.textContent = orig;
      }
    });
    $('imRegenerar').addEventListener('click', async () => {
      if (!confirm('Se recalcula este informe con los datos de hoy. ¿Continuar?')) return;
      $('imEstado').textContent = 'Regenerando…';
      const r = await api(`${base}/${sel.value}/regenerar`, { method: 'POST' });
      if (!r.res.ok) { $('imEstado').textContent = r.data?.error || 'No se pudo regenerar.'; return; }
      cargar(sel.value);
    });

    // Si ya hay un informe del mes anterior, abrimos ese; si no, el mes en curso.
    if (data.informes.length) sel.value = data.informes[0].periodo;
    cargar(sel.value);
  };

  // ===============================
  // Pop-up de bienvenida mensual: la primera vez que se entra al panel en el
  // mes, invita a revisar el informe del mes anterior (una vez por club y mes,
  // por navegador). Solo si el usuario tiene acceso y el informe ya existe.
  // ===============================
  function popupInformeMensual(periodoAnterior, clubId) {
    if (document.getElementById('imPopupOverlay')) return;
    const ov = document.createElement('div');
    ov.id = 'imPopupOverlay';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;';
    ov.innerHTML = `
      <div role="dialog" aria-modal="true" style="background:#fff;border-radius:16px;max-width:420px;width:100%;padding:28px 24px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.25);font-family:Arial,sans-serif;">
        <div style="font-size:44px;line-height:1;margin-bottom:8px;">📈</div>
        <h3 style="margin:0 0 8px;font-size:20px;color:#111827;">¡Ya está listo tu informe de ${esc(nombrePeriodo(periodoAnterior))}!</h3>
        <p style="margin:0 0 20px;color:#4b5563;font-size:15px;line-height:1.5;">Preparamos un resumen con la cobranza, los socios con deuda, la asistencia y el uso de la app. Tomate un minutito para revisarlo: ¡gracias por hacer crecer tu club! 💙</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;">
          <button id="imPopupVer" class="btn btn-primary" style="padding:10px 18px;">Ver informe</button>
          <button id="imPopupLuego" class="btn" style="padding:10px 18px;">Más tarde</button>
        </div>
      </div>`;
    document.body.appendChild(ov);
    const cerrar = () => ov.remove();
    ov.addEventListener('click', (e) => { if (e.target === ov) cerrar(); });
    document.getElementById('imPopupLuego').addEventListener('click', cerrar);
    document.getElementById('imPopupVer').addEventListener('click', () => {
      cerrar();
      document.querySelector('[data-section="informe-mensual"]')?.click();
    });
  }

  async function chequearPopupInformeMensual() {
    try {
      // Esperamos a que el panel termine de cargar rol y club (hasta ~20 s)
      let intentos = 0;
      while ((!window.__clubPerms || !localStorage.getItem('activeClubId')) && intentos < 40) {
        await new Promise((r) => setTimeout(r, 500));
        intentos++;
      }
      const perms = window.__clubPerms;
      const clubId = localStorage.getItem('activeClubId');
      if (!perms || !clubId || !perms.canAccess('informe-mensual')) return;

      const { res, data } = await api(`/club/${clubId}/informes-mensuales`);
      if (!res.ok || !data?.ok || !data.informes.length) return;

      const [a, m] = String(data.periodo_actual).split('-').map(Number);
      const ant = m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
      if (!data.informes.some((i) => i.periodo === ant)) return;

      const key = `im_popup_${clubId}_${data.periodo_actual}`;
      try { if (localStorage.getItem(key)) return; } catch {}
      try { localStorage.setItem(key, '1'); } catch {}
      popupInformeMensual(ant, clubId);
    } catch (e) {
      // best-effort: si algo falla, simplemente no se muestra el aviso
    }
  }

  chequearPopupInformeMensual();
})();
