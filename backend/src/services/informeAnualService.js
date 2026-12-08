// src/services/informeAnualService.js
//
// Informe de CIERRE DE AÑO de un club. 100% datos reales de la base + reglas
// fijas (sin IA): arma los números del año y, con ellos, las mayores virtudes,
// las mayores deficiencias, las oportunidades de mejora para el año siguiente y
// un resumen de cierre.
//
// - calcularInformeAnual(clubId, anio) -> objeto con todo (lo usa el PDF).
// Cada bloque se calcula por separado: si uno falla (tabla/columna que todavía
// no existe) queda en null y el resto del informe sigue funcionando.
const db = require('../db');
const mensual = require('./informeMensualService');

const num = (v) => (v === null || v === undefined ? 0 : Number(v));
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const money = (n) => '$ ' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

async function seguro(nombre, fn) {
  try {
    return await fn();
  } catch (e) {
    console.warn(`⚠ informe anual (${nombre}):`, e.message);
    return null;
  }
}

function rangoAnio(anio) {
  return { desde: `${anio}-01-01`, hasta: `${anio + 1}-01-01` };
}

// Serie de 12 meses a partir de filas { mes, v }
function serie12(rows, campo = 'v') {
  const out = Array(12).fill(0);
  (rows || []).forEach((r) => {
    const m = Number(r.mes);
    if (m >= 1 && m <= 12) out[m - 1] = num(r[campo]);
  });
  return out;
}

async function bloqueClubAnual(clubId) {
  const r = await db.query(
    `SELECT name, logo_url, color_primary, color_secondary, color_accent, city, province, payment_due_day,
            COALESCE(whatsapp_habilitado,false) AS whatsapp_habilitado,
            COALESCE(tienda_habilitada,false) AS tienda_habilitada
     FROM clubs WHERE id = $1`,
    [clubId]
  );
  return r.rows[0] || null;
}

async function bloqueFinanzasAnual(clubId, anio) {
  const { desde, hasta } = rangoAnio(anio);
  const prev = rangoAnio(anio - 1);
  const [c, o, g, cPrev] = await Promise.all([
    db.query(
      `SELECT EXTRACT(MONTH FROM fecha_pago)::int AS mes, COALESCE(SUM(monto),0) AS v
       FROM pagos_mensuales WHERE club_id = $1 AND fecha_pago >= $2 AND fecha_pago < $3 GROUP BY 1`,
      [clubId, desde, hasta]
    ),
    db.query(
      `SELECT EXTRACT(MONTH FROM fecha)::int AS mes, COALESCE(SUM(monto),0) AS v
       FROM ingresos_generales WHERE club_id = $1 AND activo = true AND fecha >= $2 AND fecha < $3 GROUP BY 1`,
      [clubId, desde, hasta]
    ),
    db.query(
      `SELECT EXTRACT(MONTH FROM periodo)::int AS mes, COALESCE(SUM(monto),0) AS v
       FROM gastos WHERE club_id = $1 AND activo = true AND periodo >= $2 AND periodo < $3 GROUP BY 1`,
      [clubId, desde, hasta]
    ),
    db.query(
      `SELECT COALESCE(SUM(monto),0) AS v FROM pagos_mensuales
       WHERE club_id = $1 AND fecha_pago >= $2 AND fecha_pago < $3`,
      [clubId, prev.desde, prev.hasta]
    ),
  ]);
  const cuotas = serie12(c.rows);
  const otros = serie12(o.rows);
  const gastos = serie12(g.rows);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const cuotasTotal = sum(cuotas);
  const otrosTotal = sum(otros);
  const gastosTotal = sum(gastos);
  const ingresos = cuotasTotal + otrosTotal;
  const cuotasPrev = num(cPrev.rows[0]?.v);
  return {
    cuotas_por_mes: cuotas,
    otros_ingresos_por_mes: otros,
    gastos_por_mes: gastos,
    cuotas_total: cuotasTotal,
    otros_ingresos_total: otrosTotal,
    ingresos_total: ingresos,
    gastos_total: gastosTotal,
    resultado: ingresos - gastosTotal,
    cuotas_anio_anterior: cuotasPrev,
    variacion_vs_anio_anterior_pct:
      cuotasPrev > 0 ? Math.round(((cuotasTotal - cuotasPrev) / cuotasPrev) * 1000) / 10 : null,
  };
}

async function bloqueSociosAnual(clubId, anio) {
  const { desde, hasta } = rangoAnio(anio);
  const [r, altas, porAct] = await Promise.all([
    db.query(
      `SELECT COUNT(*) FILTER (WHERE activo = true)::int AS activos,
              COUNT(*) FILTER (WHERE activo = true AND becado = true)::int AS becados,
              COUNT(*) FILTER (WHERE fecha_ingreso >= $2 AND fecha_ingreso < $3)::int AS altas
       FROM socios WHERE club_id = $1`,
      [clubId, desde, hasta]
    ),
    db.query(
      `SELECT EXTRACT(MONTH FROM fecha_ingreso)::int AS mes, COUNT(*)::int AS v
       FROM socios WHERE club_id = $1 AND fecha_ingreso >= $2 AND fecha_ingreso < $3 GROUP BY 1`,
      [clubId, desde, hasta]
    ),
    db.query(
      `SELECT COALESCE(NULLIF(actividad,''),'Sin actividad') AS actividad, COUNT(*)::int AS socios
       FROM socios WHERE club_id = $1 AND activo = true
       GROUP BY 1 ORDER BY socios DESC, 1 LIMIT 8`,
      [clubId]
    ),
  ]);
  let bajas = null;
  let bajasMes = Array(12).fill(0);
  try {
    const b = await db.query(
      `SELECT EXTRACT(MONTH FROM fecha_baja)::int AS mes, COUNT(*)::int AS v
       FROM socios WHERE club_id = $1 AND activo = false AND fecha_baja >= $2 AND fecha_baja < $3 GROUP BY 1`,
      [clubId, desde, hasta]
    );
    bajasMes = serie12(b.rows);
    bajas = bajasMes.reduce((x, y) => x + y, 0);
  } catch (e) {
    console.warn('⚠ informe anual (bajas):', e.message);
  }
  const x = r.rows[0];
  return {
    activos: x.activos,
    becados: x.becados,
    altas: x.altas,
    bajas,
    saldo: bajas === null ? null : x.altas - bajas,
    altas_por_mes: serie12(altas.rows),
    bajas_por_mes: bajasMes,
    por_actividad: porAct.rows,
  };
}

async function bloqueAsistenciaAnual(clubId, anio) {
  const { desde, hasta } = rangoAnio(anio);
  const [t, a] = await Promise.all([
    db.query(
      `SELECT COUNT(DISTINCT e.id)::int AS eventos,
              COUNT(d.id) FILTER (WHERE d.origen = 'convocado' AND d.presente = true)::int AS presentes,
              COUNT(d.id) FILTER (WHERE d.origen = 'convocado')::int AS convocatorias,
              COUNT(DISTINCT e.fecha)::int AS dias
       FROM asistencia_eventos e LEFT JOIN asistencia_detalle d ON d.evento_id = e.id
       WHERE e.club_id = $1 AND e.fecha >= $2 AND e.fecha < $3`,
      [clubId, desde, hasta]
    ),
    db.query(
      `SELECT e.actividad,
              COUNT(DISTINCT e.id)::int AS eventos,
              COUNT(d.id) FILTER (WHERE d.origen = 'convocado' AND d.presente = true)::int AS presentes,
              COUNT(d.id) FILTER (WHERE d.origen = 'convocado')::int AS convocatorias
       FROM asistencia_eventos e LEFT JOIN asistencia_detalle d ON d.evento_id = e.id
       WHERE e.club_id = $1 AND e.fecha >= $2 AND e.fecha < $3
       GROUP BY e.actividad`,
      [clubId, desde, hasta]
    ),
  ]);
  const x = t.rows[0];
  return {
    eventos: x.eventos,
    dias_con_asistencia: x.dias,
    pct_asistencia: pct(x.presentes, x.convocatorias),
    por_actividad: a.rows
      .map((r) => ({ actividad: r.actividad || 'Sin actividad', eventos: r.eventos, pct: pct(r.presentes, r.convocatorias) }))
      .filter((r) => r.pct !== null)
      .sort((p, q) => q.pct - p.pct),
  };
}

async function bloqueComunicacionAnual(clubId, anio, whatsappHabilitado) {
  const { desde, hasta } = rangoAnio(anio);
  const [n, f, w] = await Promise.all([
    db.query(`SELECT COUNT(*)::int AS n FROM noticias WHERE club_id = $1 AND created_at >= $2 AND created_at < $3`, [clubId, desde, hasta]),
    db.query(
      `SELECT COUNT(*)::int AS n FROM notificaciones
       WHERE club_id = $1 AND activo = true AND sent_at IS NOT NULL AND created_at >= $2 AND created_at < $3`,
      [clubId, desde, hasta]
    ),
    whatsappHabilitado
      ? db.query(`SELECT COUNT(*)::int AS n FROM whatsapp_mensajes WHERE club_id = $1 AND created_at >= $2 AND created_at < $3`, [clubId, desde, hasta])
      : Promise.resolve(null),
  ]);
  return { noticias: n.rows[0].n, notificaciones: f.rows[0].n, whatsapp: w ? w.rows[0].n : null };
}

async function bloquePanelAnual(clubId, anio) {
  const { desde, hasta } = rangoAnio(anio);
  const r = await db.query(
    `SELECT COUNT(*)::int AS acciones, COUNT(DISTINCT created_at::date)::int AS dias,
            COUNT(DISTINCT COALESCE(user_id::text, email))::int AS usuarios
     FROM admin_activity_log WHERE club_id = $1 AND created_at >= $2 AND created_at < $3`,
    [clubId, desde, hasta]
  );
  return r.rows[0];
}

// ===============================
// Análisis: virtudes / deficiencias / oportunidades / resumen
// Cada regla agrega { peso, titulo, texto }; se muestran las de mayor peso.
// ===============================
function analizar(d, anio, hoy = new Date()) {
  const V = [];
  const D = [];
  const O = [];
  const v = (peso, titulo, texto) => V.push({ peso, titulo, texto });
  const df = (peso, titulo, texto) => D.push({ peso, titulo, texto });
  const op = (peso, titulo, texto) => O.push({ peso, titulo, texto });

  const f = d.finanzas, s = d.socios, m = d.morosos, a = d.asistencia, c = d.comunicacion;
  const ap = d.app, pn = d.panel, di = d.datos_incompletos, al = d.alcance_push;

  // meses con cobranza (se excluye el mes en curso si el año no cerró)
  const mesTope = hoy.getFullYear() === anio ? hoy.getMonth() : 12; // meses completos
  let tendencia = null;
  let mejorMes = null;
  let peorMes = null;
  let mesesRojo = 0;
  if (f) {
    const conDatos = [];
    for (let i = 0; i < mesTope; i++) if (f.cuotas_por_mes[i] > 0) conDatos.push(i);
    if (conDatos.length >= 6) {
      const avg = (idx) => idx.reduce((x, i) => x + f.cuotas_por_mes[i], 0) / idx.length;
      const ini = avg(conDatos.slice(0, 3));
      const fin = avg(conDatos.slice(-3));
      if (ini > 0) tendencia = Math.round(((fin - ini) / ini) * 1000) / 10;
    }
    if (conDatos.length >= 2) {
      mejorMes = conDatos.reduce((x, i) => (f.cuotas_por_mes[i] > f.cuotas_por_mes[x] ? i : x), conDatos[0]);
      peorMes = conDatos.reduce((x, i) => (f.cuotas_por_mes[i] < f.cuotas_por_mes[x] ? i : x), conDatos[0]);
    }
    for (let i = 0; i < mesTope; i++) {
      const ing = f.cuotas_por_mes[i] + f.otros_ingresos_por_mes[i];
      if (f.gastos_por_mes[i] > 0 && f.gastos_por_mes[i] > ing) mesesRojo++;
    }
  }
  d._derivados = { tendencia, mejor_mes: mejorMes, peor_mes: peorMes, meses_en_rojo: mesesRojo };

  // ---------- Virtudes ----------
  if (m && m.pct_al_dia !== null && m.pct_al_dia >= 70) {
    v(m.pct_al_dia >= 80 ? 9 : 6, 'Cobranza sana', `El ${m.pct_al_dia}% de los socios con pagos registrados está al día con sus cuotas, un nivel que da previsibilidad a las finanzas del club.`);
  }
  if (tendencia !== null && tendencia >= 10) {
    v(8, 'Cobranza en crecimiento', `Las cuotas cobradas por mes crecieron un ${tendencia}% entre el inicio y el cierre del año.`);
  }
  if (f && f.variacion_vs_anio_anterior_pct !== null && f.variacion_vs_anio_anterior_pct >= 10) {
    v(8, 'Más recaudación que el año anterior', `Se cobró ${f.variacion_vs_anio_anterior_pct}% más en cuotas que en ${anio - 1}.`);
  }
  if (f && f.gastos_total > 0 && f.resultado > 0) {
    v(8, 'Resultado económico positivo', `Los ingresos (${money(f.ingresos_total)}) superaron a los gastos (${money(f.gastos_total)}): el año cerró con un saldo a favor de ${money(f.resultado)}.`);
  }
  if (s && s.saldo !== null && s.saldo >= 1) {
    v(7, 'La base de socios creció', `Hubo ${s.altas} alta(s) contra ${s.bajas} baja(s): un saldo de +${s.saldo} socios en el año.`);
  } else if (s && s.bajas === null && s.altas >= 10) {
    v(6, 'Ingreso de nuevos socios', `Se sumaron ${s.altas} socios nuevos durante el año.`);
  }
  if (a && a.eventos > 0 && a.pct_asistencia !== null && a.pct_asistencia >= 75) {
    const mejor = a.por_actividad.find((x) => x.eventos >= 3);
    v(7, 'Alta asistencia', `La asistencia general fue del ${a.pct_asistencia}% sobre ${a.eventos} eventos registrados${mejor ? `; la actividad con mejor asistencia fue ${mejor.actividad} (${mejor.pct}%)` : ''}.`);
  }
  if (ap && ap.pct_30_dias !== null && ap.pct_30_dias >= 30) {
    v(7, 'La app del socio se usa', `El ${ap.pct_30_dias}% de los socios abrió la app en los últimos 30 días.`);
  } else if (ap && ap.pct_alguna_vez !== null && ap.pct_alguna_vez >= 60) {
    v(5, 'Buena instalación de la app', `El ${ap.pct_alguna_vez}% de los socios activos ingresó alguna vez a la app.`);
  }
  if (c && c.noticias >= 12) v(5, 'Comunicación activa', `Se publicaron ${c.noticias} noticias en el año, manteniendo informados a los socios.`);
  if (c && c.notificaciones >= 12) v(5, 'Uso de notificaciones', `Se enviaron ${c.notificaciones} notificaciones a los socios durante el año.`);
  if (pn && pn.dias >= 100) v(5, 'Gestión constante', `El panel se usó en ${pn.dias} días distintos del año, lo que muestra una administración al día.`);
  else if (pn && pn.dias >= 40) v(3, 'Uso regular del panel', `Se trabajó en el panel durante ${pn.dias} días del año.`);
  if (di && di.total_activos > 0 && di.con_algun_faltante / di.total_activos <= 0.1) {
    v(5, 'Base de datos completa', 'Casi todos los socios tienen cargados teléfono, mail, foto y fecha de nacimiento.');
  }
  if (al && al.socios_activos >= 20 && al.pct_con_push !== null && al.pct_con_push >= 60) {
    v(6, 'Buen alcance de notificaciones', `El ${al.pct_con_push}% de los socios tiene un celular registrado para recibir avisos.`);
  }
  if (s && s.activos >= 200) v(3, 'Club con masa de socios', `El club cierra el año con ${s.activos} socios activos.`);

  // ---------- Deficiencias + oportunidades ----------
  if (m && m.total_evaluados > 0) {
    const pMor = pct(m.deben_2_o_mas, m.total_evaluados);
    if (pMor !== null && pMor > 10) {
      df(pMor > 20 ? 9 : 8, 'Morosidad alta', `${m.deben_2_o_mas} socios (${pMor}% de los evaluados) deben 2 o más cuotas${m.deben_3_o_mas ? `, y ${m.deben_3_o_mas} deben 3 o más` : ''}.`);
      op(9, 'Automatizar el recordatorio de cuota', 'Programar en Notificaciones un aviso mensual con destino "En falta de pago" (por ejemplo el día 12) y contactar por WhatsApp a quienes deben 2 o más cuotas, usando el listado del Informe mensual.');
    }
    const pSin = pct(m.sin_pagos_registrados, s ? s.activos : m.total_evaluados);
    if (pSin !== null && pSin > 5) {
      df(6, 'Socios sin ningún pago registrado', `${m.sin_pagos_registrados} socios activos nunca tuvieron un pago cargado, lo que distorsiona la cobranza real.`);
      op(7, 'Depurar la base de socios', 'Revisar el listado de socios sin pagos: desactivar a quienes ya no son parte del club y cargar los pagos de quienes sí abonan.');
    }
  }
  if (tendencia !== null && tendencia <= -10) {
    df(9, 'Cobranza en baja', `Las cuotas cobradas por mes cayeron un ${Math.abs(tendencia)}% entre el inicio y el cierre del año.`);
    op(8, 'Revertir la caída de cobranza', 'Analizar en qué meses y actividades cayó el cobro y reforzar los recordatorios automáticos y los medios de pago disponibles (transferencia, Mercado Pago).');
  }
  if (f && f.gastos_total > 0 && f.resultado < 0) {
    df(9, 'Resultado económico negativo', `Los gastos (${money(f.gastos_total)}) superaron a los ingresos (${money(f.ingresos_total)}) por ${money(Math.abs(f.resultado))}.`);
    op(8, 'Equilibrar ingresos y gastos', 'Revisar el valor de las cuotas y los gastos recurrentes del año para llegar a 2027 con resultado positivo.');
  } else if (mesesRojo >= 3) {
    df(6, 'Meses con gastos mayores a los ingresos', `En ${mesesRojo} meses del año los gastos superaron a los ingresos.`);
  }
  if (f && f.gastos_total === 0 && f.ingresos_total > 0) {
    df(4, 'No hay gastos cargados', 'No se registraron gastos en la plataforma, por lo que no se puede medir el resultado real del club.');
    op(5, 'Cargar los gastos mensuales', 'Registrar los gastos en la sección Finanzas para conocer el resultado real y planificar con datos.');
  }
  if (s && s.saldo !== null && s.saldo < 0) {
    df(8, 'Se perdieron socios', `Hubo ${s.bajas} baja(s) contra ${s.altas} alta(s): un saldo de ${s.saldo} socios en el año.`);
    op(7, 'Plan de retención y captación', 'Contactar a los socios con muchas faltas antes de que se den de baja y sumar una campaña de captación con el formulario de postulación del club.');
  }
  if (a) {
    if (a.eventos === 0) {
      df(7, 'No se registró asistencia', 'Durante el año no se cargó asistencia, por lo que no hay forma de detectar quién deja de ir.');
      op(8, 'Registrar la asistencia en cada entrenamiento', 'Usar la sección Asistencia en cada actividad: permite ver quién falta y actuar antes de la baja.');
    } else if (a.pct_asistencia !== null && a.pct_asistencia < 60) {
      df(7, 'Asistencia baja', `La asistencia general fue del ${a.pct_asistencia}%.`);
      op(6, 'Mejorar la asistencia', 'Revisar las actividades con menor asistencia y avisar por notificación los horarios y novedades de cada una.');
    }
  }
  if (ap && ap.socios_activos >= 20) {
    if (ap.pct_30_dias !== null && ap.pct_30_dias < 15) {
      df(7, 'Poco uso de la app', `Solo el ${ap.pct_30_dias}% de los socios abrió la app en los últimos 30 días.`);
    }
    if (ap.nunca_ingresaron > ap.socios_activos / 2) {
      df(7, 'Muchos socios nunca entraron a la app', `${ap.nunca_ingresaron} de ${ap.socios_activos} socios activos nunca ingresaron.`);
    }
    if ((ap.pct_30_dias !== null && ap.pct_30_dias < 15) || ap.nunca_ingresaron > ap.socios_activos / 2) {
      op(8, 'Campaña para que descarguen y usen la app', 'Cartel con QR en la entrada, aviso en cada entrenamiento y una notificación de bienvenida con el paso a paso. Pedir a profes y delegados que ayuden a instalarla.');
    }
  }
  if (al && al.socios_activos >= 20 && al.pct_con_push !== null && al.pct_con_push < 50) {
    df(6, 'Bajo alcance de las notificaciones', `Solo el ${al.pct_con_push}% de los socios tiene un celular registrado para recibir avisos.`);
    op(6, 'Ampliar el alcance de los avisos', 'Pedir a los socios que actualicen la app y la abran: sin celular registrado no se enteran de lo que se envía. Mientras tanto, reforzar con WhatsApp.');
  }
  if (c) {
    if (c.noticias < 6) {
      df(5, 'Pocas noticias publicadas', `Se publicaron ${c.noticias} noticias en todo el año.`);
      op(5, 'Publicar una noticia por semana', 'Resultados, fotos y novedades mantienen a los socios conectados y acercan a las familias al club.');
    }
    if (c.notificaciones < 6) {
      df(5, 'Pocas notificaciones enviadas', `Se enviaron ${c.notificaciones} notificaciones en el año.`);
      op(5, 'Usar más las notificaciones', 'Enviar avisos de horarios, eventos y recordatorios; los cumpleaños ya se avisan automáticamente.');
    }
  }
  if (di && di.total_activos > 0) {
    const pTel = pct(di.sin_telefono, di.total_activos);
    const pFoto = pct(di.sin_foto, di.total_activos);
    if ((pTel !== null && pTel > 15) || (pFoto !== null && pFoto > 30)) {
      df(6, 'Datos de socios incompletos', `Sin teléfono: ${di.sin_telefono}, sin foto: ${di.sin_foto}, sin mail: ${di.sin_email} (sobre ${di.total_activos} socios activos).`);
      op(6, 'Completar los datos de los socios', 'Sin teléfono no llega WhatsApp y sin foto el carnet queda incompleto. Usar el formulario de actualización y el listado del Informe mensual.');
    }
  }
  if (pn && pn.dias < 20) {
    df(5, 'Poco uso del panel', `El panel se usó solo ${pn.dias} día(s) en el año.`);
    op(5, 'Rutina semanal de gestión', 'Reservar un momento fijo de la semana para cargar pagos, asistencia y novedades, y revisar el Informe mensual el día 1.');
  }

  // Oportunidades generales (siempre suman valor)
  op(3, 'Revisar el Informe mensual cada día 1', 'Llega por mail a los administradores con el resumen del mes y los socios a contactar.');
  op(2, 'Aprovechar todas las funciones de la plataforma', 'Agenda, tienda online, reservas de espacios y recibos permiten ordenar la gestión y generar ingresos adicionales.');

  const top = (arr, n) => arr.sort((x, y) => y.peso - x.peso).slice(0, n);
  const virtudes = top(V, 5);
  const deficiencias = top(D, 5);
  const oportunidades = top(O, 6);

  if (virtudes.length < 2 && s) {
    virtudes.push({ peso: 1, titulo: 'Club activo en la plataforma', texto: `El club cierra ${anio} con ${s.activos} socios activos gestionados en Todo Sobre Mi Club.` });
  }
  if (!deficiencias.length) {
    deficiencias.push({ peso: 1, titulo: 'Sin deficiencias relevantes', texto: 'Los indicadores medidos no muestran puntos críticos este año.' });
  }

  // ---------- Resumen ----------
  const puntaje = virtudes.reduce((x, y) => x + y.peso, 0) - deficiencias.reduce((x, y) => x + (y.peso > 1 ? y.peso : 0), 0);
  let veredicto;
  if (puntaje >= 12) veredicto = `fue un año sólido: los resultados positivos superaron con claridad a los puntos pendientes.`;
  else if (puntaje >= 0) veredicto = `fue un año positivo, con logros concretos y algunos puntos a mejorar que conviene atender.`;
  else veredicto = `fue un año de transición: hay trabajo por delante, y los datos muestran con claridad por dónde empezar.`;

  const nombre = d.club?.name || 'El club';
  const parrafos = [];
  const partes = [];
  if (s) partes.push(`cierra con ${s.activos} socios activos${s.bajas !== null ? ` (${s.altas} altas y ${s.bajas} bajas en el año)` : ` (${s.altas} altas en el año)`}`);
  if (f && f.cuotas_total > 0) partes.push(`cobró ${money(f.cuotas_total)} en cuotas`);
  if (f && f.gastos_total > 0) partes.push(`${f.resultado >= 0 ? 'tuvo un resultado positivo' : 'tuvo un resultado negativo'} de ${money(Math.abs(f.resultado))}`);
  parrafos.push(`${nombre} ${partes.length ? partes.join(', ') : 'cierra el año'}. En conjunto, ${anio} ${veredicto}`);
  if (virtudes[0] && deficiencias[0] && deficiencias[0].peso > 1) {
    parrafos.push(`Lo mejor del año: ${virtudes[0].titulo.toLowerCase()}. Lo que más conviene mejorar: ${deficiencias[0].titulo.toLowerCase()}.`);
  }
  const prios = oportunidades.slice(0, 3).map((x) => x.titulo.toLowerCase());
  if (prios.length) parrafos.push(`Para ${anio + 1} sugerimos priorizar: ${prios.join('; ')}.`);
  parrafos.push(`Gracias por confiar en Todo Sobre Mi Club para acompañar la gestión del club. ¡Vamos por un gran ${anio + 1}!`);

  return { virtudes, deficiencias, oportunidades, resumen: { parrafos } };
}

// ===============================
// Informe completo
// ===============================
async function calcularInformeAnual(clubId, anio) {
  anio = Number(anio);
  if (!Number.isInteger(anio) || anio < 2020 || anio > 2100) throw new Error('Año inválido');
  const club = await bloqueClubAnual(clubId);
  if (!club) throw new Error('Club no encontrado');
  const b = mensual._bloques;
  const p = { desde: `${anio}-01-01`, hasta: `${anio + 1}-01-01` };

  const [finanzas, socios, asistencia, comunicacion, panel, morosos, app, datosIncompletos, alcancePush] = await Promise.all([
    seguro('finanzas', () => bloqueFinanzasAnual(clubId, anio)),
    seguro('socios', () => bloqueSociosAnual(clubId, anio)),
    seguro('asistencia', () => bloqueAsistenciaAnual(clubId, anio)),
    seguro('comunicacion', () => bloqueComunicacionAnual(clubId, anio, club.whatsapp_habilitado)),
    seguro('panel', () => bloquePanelAnual(clubId, anio)),
    seguro('morosos', () => b.bloqueMorosos(clubId)),
    seguro('app', () => b.bloqueApp(clubId)),
    seguro('datos incompletos', () => b.bloqueDatosIncompletos(clubId)),
    seguro('alcance push', () => b.bloqueAlcancePush(clubId, p)),
  ]);

  // Los listados no van en el informe anual (solo conteos)
  if (morosos) { delete morosos.listado; delete morosos.listado_sin_pagos; }
  if (app) { delete app.listado_ingresaron; delete app.listado_nunca; }
  if (datosIncompletos) delete datosIncompletos.listado;
  if (alcancePush) delete alcancePush.listado_sin_push;

  const d = {
    anio,
    generado_at: new Date().toISOString(),
    club: { nombre: club.name, name: club.name, logo_url: club.logo_url || null, color_primary: club.color_primary || null, color_secondary: club.color_secondary || null, color_accent: club.color_accent || null, ciudad: club.city || null, provincia: club.province || null },
    finanzas, socios, asistencia, comunicacion, panel,
    morosos, app, datos_incompletos: datosIncompletos, alcance_push: alcancePush,
  };
  Object.assign(d, analizar(d, anio));
  return d;
}

module.exports = { calcularInformeAnual, analizar, MESES };
