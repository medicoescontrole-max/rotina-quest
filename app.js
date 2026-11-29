// =========================================================
// 1. CONEXÃO COM O SUPABASE
// =========================================================
const SUPABASE_URL = 'https://doaevhwsufdowcfliuaw.supabase.co';
const SUPABASE_KEY = 'sb_publishable_bNtMPfe1uOVtYYr8uPfUVg_kIdPej15';
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// =========================================================
// 2. ESTADO GLOBAL DO APLICATIVO
// =========================================================
let usuarioAtual = null;
let perfil = null;
let tarefas = [];
let historicoHoje = [];
let historicoOntem = [];
let historicoSemana = [];
let recompensas = [];
let diarioSessoes = [];

let filtroDia = 'HOJE';
let filtroCategoria = 'TODAS';
let modoAuth = 'login'; // 'login' ou 'signup'

// Estado do Pomodoro
let pomoSegundos = 25 * 60;
let pomoModo = 'FOCO';
let pomoIntervalo = null;
let pomoTarefaSelecionada = null;

// Controle de alertas já disparados no dia (evita repetir o mesmo bipe)
const alertasDisparados = new Set();

const DIAS_MAP = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab'];

function getDataOffsetISO(diasOffset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + diasOffset);
  const ano = d.getFullYear();
  const mes = String(d.getMonth() + 1).padStart(2, '0');
  const dia = String(d.getDate()).padStart(2, '0');
  return `${ano}-${mes}-${dia}`;
}

function getDiaSemanaOffset(diasOffset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + diasOffset);
  return DIAS_MAP[d.getDay()];
}

function formatarDataHoraBR(isoStr) {
  if (!isoStr) return '';
  const data = new Date(isoStr);
  return data.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function escaparHTML(str) {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mostrarToast(msg, cor = '#10b981') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.style.background = cor;
  toast.style.color = cor === '#ef4444' ? '#ffffff' : '#064e3b';
  toast.classList.remove('oculto');
  setTimeout(() => toast.classList.add('oculto'), 3800);
}

// =========================================================
// 3. MOTOR DE SOM (WEB AUDIO API) E NOTIFICAÇÕES DE HORÁRIO
// =========================================================
function tocarSomAlerta(tipo = 'aviso') {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (tipo === 'pomodoro') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(587.33, ctx.currentTime); // Ré5
      osc.frequency.setValueAtTime(880, ctx.currentTime + 0.18); // Lá5
      gain.gain.setValueAtTime(0.25, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.65);
      osc.start();
      osc.stop(ctx.currentTime + 0.65);
    } else {
      // Bipe duplo suave para alerta de 15 min antes / início de tarefa
      osc.type = 'sine';
      osc.frequency.setValueAtTime(659.25, ctx.currentTime); // Mi5
      osc.frequency.setValueAtTime(783.99, ctx.currentTime + 0.15); // Sol5
      gain.gain.setValueAtTime(0.22, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
    }
  } catch (e) {
    // Ignora caso o navegador bloqueie áudio antes de interação
  }
}

async function ativarPermissaoAlertas() {
  tocarSomAlerta('aviso');
  if (!('Notification' in window)) {
    mostrarToast('🔔 Som ativado! Este navegador não suporta notificações pop-up.', '#f59e0b');
    return;
  }
  const perm = await Notification.requestPermission();
  atualizarBotaoAlertas();
  if (perm === 'granted') {
    mostrarToast('🔔 Alertas e som ativados! Você será avisado 15 min antes de cada tarefa.');
  } else {
    mostrarToast('⚠️ Permissão de notificação negada no navegador; manteremos o alerta sonoro.', '#f59e0b');
  }
}

function atualizarBotaoAlertas() {
  const btn = document.getElementById('btn-ativar-alertas');
  if (!btn) return;
  if ('Notification' in window && Notification.permission === 'granted') {
    btn.textContent = '🔔 Alertas ON';
    btn.classList.add('ativo');
  } else {
    btn.textContent = '🔔 Ativar Alertas';
    btn.classList.remove('ativo');
  }
}

function dispararNotificacaoSistema(titulo, corpo, tipoSom = 'aviso') {
  tocarSomAlerta(tipoSom);
  mostrarToast(`${titulo} — ${corpo}`, '#f59e0b');

  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(titulo, { body: corpo });
    } catch (e) {
      // Fallback silencioso
    }
  }
}

function verificarAlertasAgendados() {
  if (!usuarioAtual || tarefas.length === 0) return;

  const agora = new Date();
  const hojeISO = getDataOffsetISO(0);
  const diaHoje = getDiaSemanaOffset(0);
  const minutosAgora = agora.getHours() * 60 + agora.getMinutes();

  tarefas.forEach((t) => {
    if (!t.dias_semana.includes(diaHoje)) return;

    const regHoje = historicoHoje.find((h) => h.tarefa_id === t.id);
    if (regHoje && regHoje.concluida) return;

    const [h, m] = t.horario_inicio.slice(0, 5).split(':').map(Number);
    const minutosTarefa = h * 60 + m;
    const diff = minutosTarefa - minutosAgora;

    // 1. Alerta exato de 15 minutos de antecedência
    const chave15 = `${hojeISO}-${t.id}-15m`;
    if (diff === 15 && !alertasDisparados.has(chave15)) {
      alertasDisparados.add(chave15);
      dispararNotificacaoSistema(
        `⏰ Em 15 min: ${t.titulo}`,
        `Começa às ${t.horario_inicio.slice(0, 5)} (${t.duracao_minutos} min). Prepare seu material!`
      );
    }

    // 2. Alerta na hora exata de início
    const chave0 = `${hojeISO}-${t.id}-0m`;
    if (diff === 0 && !alertasDisparados.has(chave0)) {
      alertasDisparados.add(chave0);
      dispararNotificacaoSistema(
        `🚀 Hora de começar: ${t.titulo}`,
        `Bloco agendado para agora (${t.horario_inicio.slice(0, 5)}).`
      );
    }
  });

  // Atualiza destaque visual dos cartões que estão nos próximos 15 minutos
  if (filtroDia === 'HOJE') {
    renderizarTarefas();
  }
}

setInterval(verificarAlertasAgendados, 20000);

// =========================================================
// 4. AUTENTICAÇÃO, CADASTRO E INICIALIZAÇÃO
// =========================================================
function alternarModoAuth(modo) {
  modoAuth = modo;
  document.getElementById('tab-entrar').classList.toggle('ativo', modo === 'login');
  document.getElementById('tab-cadastrar').classList.toggle('ativo', modo === 'signup');
  document.getElementById('btn-entrar').textContent = modo === 'login' ? 'Entrar no App' : 'Criar Minha Conta';
  document.getElementById('auth-subtitulo').textContent =
    modo === 'login' ? 'Entre com sua conta configurada no Supabase' : 'Crie uma nova conta pessoal gratuita';
  document.getElementById('login-erro').textContent = '';
  document.getElementById('login-sucesso').textContent = '';
}

async function recuperarSenha() {
  const email = document.getElementById('login-email').value.trim();
  const erroEl = document.getElementById('login-erro');
  const okEl = document.getElementById('login-sucesso');
  erroEl.textContent = '';
  okEl.textContent = '';

  if (!email) {
    erroEl.textContent = 'Digite seu e-mail acima primeiro para receber o link de redefinição.';
    return;
  }

  const { error } = await db.auth.resetPasswordForEmail(email, {
    redirectTo: window.location.href
  });

  if (error) {
    erroEl.textContent = 'Erro: ' + error.message;
  } else {
    okEl.textContent = 'Link de redefinição enviado para o seu e-mail!';
  }
}

async function verificarSessao() {
  const { data: { session } } = await db.auth.getSession();
  if (session) {
    usuarioAtual = session.user;
    abrirApp();
  } else {
    document.getElementById('tela-login').classList.remove('oculto');
    document.getElementById('app-principal').classList.add('oculto');
  }
}

document.getElementById('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-senha').value;
  const erroEl = document.getElementById('login-erro');
  const okEl = document.getElementById('login-sucesso');
  erroEl.textContent = '';
  okEl.textContent = '';

  if (modoAuth === 'signup') {
    const { data, error } = await db.auth.signUp({ email, password });
    if (error) {
      erroEl.textContent = 'Erro ao cadastrar: ' + error.message;
      return;
    }
    if (data.session) {
      usuarioAtual = data.user;
      abrirApp();
    } else {
      okEl.textContent = 'Conta criada! Verifique seu e-mail ou faça login.';
      alternarModoAuth('login');
    }
    return;
  }

  const { data, error } = await db.auth.signInWithPassword({ email, password });
  if (error) {
    erroEl.textContent = 'Erro ao entrar: ' + error.message;
    return;
  }
  usuarioAtual = data.user;
  abrirApp();
});

document.getElementById('btn-sair').addEventListener('click', async () => {
  await db.auth.signOut();
  location.reload();
});

async function abrirApp() {
  document.getElementById('tela-login').classList.add('oculto');
  document.getElementById('app-principal').classList.remove('oculto');
  atualizarBotaoAlertas();
  await carregarTodosDados();
  verificarAlertasAgendados();
}

async function carregarTodosDados() {
  const hoje = getDataOffsetISO(0);
  const ontem = getDataOffsetISO(-1);
  const seteDiasAtras = getDataOffsetISO(-6);

  // 1. Perfil
  let { data: perfilData } = await db
    .from('perfil_usuario')
    .select('*')
    .eq('id', usuarioAtual.id)
    .single();

  if (!perfilData) {
    const { data: novoPerfil } = await db
      .from('perfil_usuario')
      .insert({ id: usuarioAtual.id, xp_total: 0, moedas: 20, ofensiva_dias: 0, escudos_ofensiva: 0, meta_xp_diaria: 300 })
      .select()
      .single();
    perfilData = novoPerfil;
  }
  perfil = perfilData;

  // Verifica continuidade da ofensiva (se pulou ontem, usa escudo ou zera streak)
  await verificarIntegridadeOfensiva(hoje, ontem);

  // 2. Tarefas
  const { data: tarefasData } = await db
    .from('tarefas')
    .select('*')
    .eq('ativa', true)
    .order('horario_inicio', { ascending: true });
  tarefas = tarefasData || [];

  // 3. Histórico dos últimos 7 dias (cobre Hoje, Ontem e Relatório Semanal)
  const { data: histSemanaData } = await db
    .from('historico_diario')
    .select('*')
    .gte('data_execucao', seteDiasAtras);

  historicoSemana = histSemanaData || [];
  historicoHoje = historicoSemana.filter((h) => h.data_execucao === hoje);
  historicoOntem = historicoSemana.filter((h) => h.data_execucao === ontem);

  // 4. Diário de Sessões
  const { data: diarioData } = await db
    .from('diario_sessoes')
    .select('*')
    .order('criado_em', { ascending: false });
  diarioSessoes = diarioData || [];

  // 5. Recompensas
  const { data: recData } = await db
    .from('recompensas')
    .select('*')
    .order('custo_moedas', { ascending: true });
  recompensas = recData || [];

  renderizarHUD();
  renderizarTarefas();
  renderizarRecompensas();
}

async function verificarIntegridadeOfensiva(hoje, ontem) {
  if (!perfil || !perfil.ultima_data_meta || perfil.ofensiva_dias <= 0) return;
  if (perfil.ultima_data_meta === hoje || perfil.ultima_data_meta === ontem) return;

  // Perdeu o dia de ontem
  if ((perfil.escudos_ofensiva || 0) > 0) {
    const novosEscudos = perfil.escudos_ofensiva - 1;
    await db
      .from('perfil_usuario')
      .update({ escudos_ofensiva: novosEscudos, ultima_data_meta: ontem })
      .eq('id', usuarioAtual.id);
    perfil.escudos_ofensiva = novosEscudos;
    perfil.ultima_data_meta = ontem;
    mostrarToast('🛡️ Seu Escudo de Ofensiva salvou sua sequência!', '#38bdf8');
  } else {
    await db
      .from('perfil_usuario')
      .update({ ofensiva_dias: 0 })
      .eq('id', usuarioAtual.id);
    perfil.ofensiva_dias = 0;
  }
}

// =========================================================
// 5. HUD, PATENTES, OFENSIVA E META DIÁRIA
// =========================================================
function getPatentePorNivel(nivel) {
  if (nivel >= 25) return 'Lenda da Disciplina';
  if (nivel >= 15) return 'Mestre da Rotina';
  if (nivel >= 10) return 'Especialista';
  if (nivel >= 5) return 'Estrategista';
  if (nivel >= 2) return 'Constante';
  return 'Iniciante';
}

function renderizarHUD() {
  if (!perfil) return;

  const xpTotal = perfil.xp_total || 0;
  const nivel = Math.floor(xpTotal / 500) + 1;
  const xpNoNivel = xpTotal % 500;
  const pctNivel = (xpNoNivel / 500) * 100;

  document.getElementById('hud-nivel').textContent = `Nível ${nivel}`;
  document.getElementById('hud-patente').textContent = getPatentePorNivel(nivel);
  document.getElementById('hud-xp').textContent = xpTotal;
  document.getElementById('hud-xp-prox').textContent = `${xpNoNivel} / 500 XP`;
  document.getElementById('barra-xp-nivel').style.width = `${pctNivel}%`;

  document.getElementById('hud-streak').textContent = perfil.ofensiva_dias || 0;
  document.getElementById('hud-escudos').textContent = perfil.escudos_ofensiva || 0;
  document.getElementById('hud-moedas').textContent = perfil.moedas || 0;

  const listaHistAtiva = filtroDia === 'ONTEM' ? historicoOntem : historicoHoje;
  document.getElementById('label-data-ativa').textContent = filtroDia === 'ONTEM' ? 'Ontem' : 'Hoje';

  const xpDia = listaHistAtiva.reduce((acc, item) => acc + (item.concluida ? item.xp_ganho : 0), 0);
  const metaAlvo = perfil.meta_xp_diaria || 300;
  const pctMeta = Math.min(100, Math.round((xpDia / metaAlvo) * 100));

  document.getElementById('meta-xp-atual').textContent = xpDia;
  document.getElementById('meta-xp-alvo').textContent = metaAlvo;
  document.getElementById('meta-porcentagem').textContent = `${pctMeta}%`;

  const barraMeta = document.getElementById('barra-meta-diaria');
  barraMeta.style.width = `${pctMeta}%`;
  if (xpDia >= metaAlvo) {
    barraMeta.classList.add('meta-concluida');
  } else {
    barraMeta.classList.remove('meta-concluida');
  }
}

document.getElementById('meta-xp-alvo').addEventListener('click', async () => {
  const novaMeta = prompt('Defina sua nova meta diária de XP:', perfil.meta_xp_diaria);
  const valor = parseInt(novaMeta, 10);
  if (valor && valor >= 50) {
    await db.from('perfil_usuario').update({ meta_xp_diaria: valor }).eq('id', usuarioAtual.id);
    perfil.meta_xp_diaria = valor;
    renderizarHUD();
    mostrarToast(`Meta diária atualizada para ${valor} XP!`);
  }
});

// =========================================================
// 6. RENDERIZAÇÃO E GESTÃO DE TAREFAS
// =========================================================
function somarMinutosHorario(horarioStr, minutosAdd) {
  const [h, m] = horarioStr.split(':').map(Number);
  const totalMin = (h * 60 + m + minutosAdd + 1440) % 1440;
  const novoH = String(Math.floor(totalMin / 60)).padStart(2, '0');
  const novoM = String(totalMin % 60).padStart(2, '0');
  return `${novoH}:${novoM}`;
}

function renderizarTarefas() {
  const container = document.getElementById('lista-tarefas');
  const diaHoje = getDiaSemanaOffset(0);
  const diaOntem = getDiaSemanaOffset(-1);
  const agora = new Date();
  const minutosAgora = agora.getHours() * 60 + agora.getMinutes();

  const filtradas = tarefas.filter((t) => {
    const passaDia =
      filtroDia === 'TODOS' ||
      (filtroDia === 'HOJE' && t.dias_semana.includes(diaHoje)) ||
      (filtroDia === 'ONTEM' && t.dias_semana.includes(diaOntem)) ||
      t.dias_semana.includes(filtroDia);
    const passaCat = filtroCategoria === 'TODAS' || t.categoria === filtroCategoria;
    return passaDia && passaCat;
  });

  if (filtradas.length === 0) {
    container.innerHTML = `<p class="carregando" style="text-align:center;color:#94a3b8;padding:24px;">Nenhuma tarefa encontrada para este filtro. Clique em <strong>+ Nova Tarefa</strong> para começar!</p>`;
    return;
  }

  const listaHistRef = filtroDia === 'ONTEM' ? historicoOntem : historicoHoje;

  container.innerHTML = filtradas.map((t) => {
    const reg = listaHistRef.find((h) => h.tarefa_id === t.id);
    const concluida = reg && reg.concluida;
    const inicioFmt = t.horario_inicio.slice(0, 5);
    const fimFmt = somarMinutosHorario(inicioFmt, t.duracao_minutos);

    // Verifica se começa nos próximos 15 minutos
    const [h, m] = inicioFmt.split(':').map(Number);
    const diffMin = h * 60 + m - minutosAgora;
    const emBreve = filtroDia === 'HOJE' && !concluida && diffMin > 0 && diffMin <= 15;

    const badgeEmBreveHTML = emBreve
      ? `<span class="badge-aviso-15m">🔔 Em ${diffMin} min</span>`
      : '';

    const ultimoDiario = diarioSessoes.find((d) => d.tarefa_id === t.id);
    const temDetalhes = (t.notas_roteiro && t.notas_roteiro.trim() !== '') || ultimoDiario;

    let blocoDetalhesHTML = '';
    if (temDetalhes) {
      blocoDetalhesHTML = `<div class="tarefa-detalhes-box">`;
      if (t.notas_roteiro && t.notas_roteiro.trim() !== '') {
        blocoDetalhesHTML += `<div class="detalhe-linha"><span class="detalhe-tag">📌 Roteiro:</span> ${escaparHTML(t.notas_roteiro)}</div>`;
      }
      if (ultimoDiario) {
        blocoDetalhesHTML += `<div class="detalhe-linha"><span class="detalhe-tag resumo">📝 Última sessão (${formatarDataHoraBR(ultimoDiario.criado_em)}):</span> ${escaparHTML(ultimoDiario.resumo)}</div>`;
      }
      blocoDetalhesHTML += `</div>`;
    }

    const botaoLinkHTML = t.link_material
      ? `<a href="${escaparHTML(t.link_material)}" target="_blank" rel="noopener noreferrer" class="btn-link-material" title="Abrir material/aula">🔗 Material</a>`
      : '';

    return `
      <div class="tarefa-item cat-${t.categoria} ${concluida ? 'concluida' : ''} ${emBreve ? 'em-breve' : ''}">
        <div class="tarefa-topo-row">
          <div class="tarefa-esquerda">
            <button class="check-tarefa" onclick="alternarConclusaoTarefa('${t.id}')" title="Marcar como concluída">
              ${concluida ? '✓' : ''}
            </button>
            <div class="tarefa-info">
              <span class="tarefa-horario">⏰ ${inicioFmt} – ${fimFmt} (${t.duracao_minutos} min) ${badgeEmBreveHTML}</span>
              <span class="tarefa-titulo">${escaparHTML(t.titulo)}</span>
              <div class="tarefa-meta">
                <span>📁 ${t.categoria}</span>
                <span>⚡ +${t.xp_recompensa} XP</span>
                <span>🪙 +${t.moedas_recompensa}</span>
                <span>🍅 ${t.pomodoros_concluidos || 0}</span>
                <span>📅 ${t.dias_semana.join(', ')}</span>
              </div>
            </div>
          </div>
          <div class="tarefa-acoes">
            ${botaoLinkHTML}
            <button class="btn-icone" onclick="abrirModalDiario('${t.id}', false)" title="Abrir Diário de Bordo / Histórico">📖</button>
            <button class="btn-icone" onclick="selecionarTarefaPomodoro('${t.id}')" title="Focar com Pomodoro">🍅</button>
            <button class="btn-icone" onclick="abrirModalEditarTarefa('${t.id}')" title="Editar horário ou dados">✏️</button>
            <button class="btn-icone" onclick="excluirTarefa('${t.id}')" title="Excluir tarefa">🗑️</button>
          </div>
        </div>
        ${blocoDetalhesHTML}
      </div>
    `;
  }).join('');
}

async function alternarConclusaoTarefa(tarefaId) {
  const tarefa = tarefas.find((t) => t.id === tarefaId);
  if (!tarefa) return;

  const ehOntem = filtroDia === 'ONTEM';
  const dataAlvo = ehOntem ? getDataOffsetISO(-1) : getDataOffsetISO(0);
  const listaHistAlvo = ehOntem ? historicoOntem : historicoHoje;

  const regExistente = listaHistAlvo.find((h) => h.tarefa_id === tarefaId);
  const vaiConcluir = !(regExistente && regExistente.concluida);

  const deltaXP = vaiConcluir ? tarefa.xp_recompensa : -tarefa.xp_recompensa;
  const deltaMoedas = vaiConcluir ? tarefa.moedas_recompensa : -tarefa.moedas_recompensa;

  if (regExistente) {
    await db
      .from('historico_diario')
      .update({ concluida: vaiConcluir, xp_ganho: vaiConcluir ? tarefa.xp_recompensa : 0 })
      .eq('id', regExistente.id);
    regExistente.concluida = vaiConcluir;
    regExistente.xp_ganho = vaiConcluir ? tarefa.xp_recompensa : 0;
  } else {
    const { data: novoReg } = await db
      .from('historico_diario')
      .insert({
        user_id: usuarioAtual.id,
        tarefa_id: tarefaId,
        data_execucao: dataAlvo,
        concluida: true,
        xp_ganho: tarefa.xp_recompensa
      })
      .select()
      .single();
    if (novoReg) {
      listaHistAlvo.push(novoReg);
      historicoSemana.push(novoReg);
    }
  }

  // Bônus de Combo: verifica se fechou 100% das tarefas do dia
  const diaSemanaAlvo = ehOntem ? getDiaSemanaOffset(-1) : getDiaSemanaOffset(0);
  const tarefasDoDia = tarefas.filter((t) => t.dias_semana.includes(diaSemanaAlvo));
  const todasConcluidas =
    tarefasDoDia.length > 1 &&
    tarefasDoDia.every((t) => listaHistAlvo.some((h) => h.tarefa_id === t.id && h.concluida));

  const bonusComboXP = vaiConcluir && todasConcluidas ? 50 : 0;

  const novoXP = Math.max(0, (perfil.xp_total || 0) + deltaXP + bonusComboXP);
  const novasMoedas = Math.max(0, (perfil.moedas || 0) + deltaMoedas);
  let novaOfensiva = perfil.ofensiva_dias || 0;
  let ultimaDataMeta = perfil.ultima_data_meta;

  const xpDiaAtual = listaHistAlvo.reduce((acc, h) => acc + (h.concluida ? h.xp_ganho : 0), 0);
  if (vaiConcluir && xpDiaAtual >= perfil.meta_xp_diaria && ultimaDataMeta !== dataAlvo) {
    novaOfensiva += 1;
    ultimaDataMeta = dataAlvo;
    mostrarToast(`🔥 META BATIDA! Ofensiva: ${novaOfensiva} dias!`);
  } else if (bonusComboXP > 0) {
    mostrarToast(`🏆 COMBO 100% DO DIA! +${tarefa.xp_recompensa + bonusComboXP} XP!`);
  } else if (vaiConcluir) {
    mostrarToast(`+${tarefa.xp_recompensa} XP e +${tarefa.moedas_recompensa} moedas!`);
  }

  await db
    .from('perfil_usuario')
    .update({
      xp_total: novoXP,
      moedas: novasMoedas,
      ofensiva_dias: novaOfensiva,
      ultima_data_meta: ultimaDataMeta
    })
    .eq('id', usuarioAtual.id);

  perfil.xp_total = novoXP;
  perfil.moedas = novasMoedas;
  perfil.ofensiva_dias = novaOfensiva;
  perfil.ultima_data_meta = ultimaDataMeta;

  renderizarHUD();
  renderizarTarefas();
  renderizarRecompensas();

  if (vaiConcluir) {
    abrirModalDiario(tarefaId, true);
  }
}

// =========================================================
// 7. DIÁRIO DE BORDO (RESUMO DA SESSÃO E HISTÓRICO)
// =========================================================
function abrirModalDiario(tarefaId, acabouDeConcluir = false) {
  const tarefa = tarefas.find((t) => t.id === tarefaId);
  if (!tarefa) return;

  document.getElementById('diario-tarefa-id').value = tarefaId;
  document.getElementById('diario-titulo-tarefa').textContent = `📖 Diário: ${tarefa.titulo}`;
  document.getElementById('diario-subtitulo').textContent = acabouDeConcluir
    ? 'Tarefa concluída! Deixe um breve resumo do que você fez hoje para continuar daqui na próxima vez:'
    : 'Adicione uma atualização ou consulte o histórico de sessões desta atividade:';
  document.getElementById('diario-texto').value = '';

  const sessoesTarefa = diarioSessoes.filter((d) => d.tarefa_id === tarefaId);
  const listaEl = document.getElementById('lista-historico-sessoes');

  if (sessoesTarefa.length === 0) {
    listaEl.innerHTML = `<p style="color:#64748b;font-size:0.84rem;">Nenhum resumo registrado ainda para esta tarefa.</p>`;
  } else {
    listaEl.innerHTML = sessoesTarefa.map((s) => `
      <div class="sessao-item">
        <div class="sessao-data">📅 ${formatarDataHoraBR(s.criado_em)}</div>
        <div>${escaparHTML(s.resumo)}</div>
      </div>
    `).join('');
  }

  document.getElementById('modal-diario').classList.remove('oculto');
}

document.getElementById('form-diario').addEventListener('submit', async (e) => {
  e.preventDefault();
  const tarefaId = document.getElementById('diario-tarefa-id').value;
  const resumo = document.getElementById('diario-texto').value.trim();
  if (!resumo) return;

  const { data: novoRegistro, error } = await db
    .from('diario_sessoes')
    .insert({
      user_id: usuarioAtual.id,
      tarefa_id: tarefaId,
      resumo: resumo
    })
    .select()
    .single();

  if (error) {
    mostrarToast('Erro ao salvar resumo: ' + error.message, '#ef4444');
    return;
  }

  if (novoRegistro) {
    diarioSessoes.unshift(novoRegistro);
  }

  fecharModal('modal-diario');
  renderizarTarefas();
  mostrarToast('📝 Resumo salvo no Diário de Bordo!');
});

// =========================================================
// 8. RELATÓRIO SEMANAL & EXPORTAÇÃO DO DIÁRIO
// =========================================================
function abrirModalRelatorio() {
  const concluidasSemana = historicoSemana.filter((h) => h.concluida);
  const xpSemana = concluidasSemana.reduce((acc, h) => acc + (h.xp_ganho || 0), 0);

  let minutosTotais = 0;
  const porCategoria = { Estudos: 0, Exercícios: 0, Trabalho: 0, Hábito: 0 };

  concluidasSemana.forEach((h) => {
    const t = tarefas.find((item) => item.id === h.tarefa_id);
    if (t) {
      minutosTotais += t.duracao_minutos || 0;
      if (porCategoria[t.categoria] !== undefined) {
        porCategoria[t.categoria] += t.duracao_minutos || 0;
      }
    }
  });

  const horasFmt = `${Math.floor(minutosTotais / 60)}h ${minutosTotais % 60}m`;

  document.getElementById('conteudo-relatorio').innerHTML = `
    <div class="rel-box"><small>Tarefas Concluídas (7d)</small><strong>${concluidasSemana.length}</strong></div>
    <div class="rel-box"><small>Tempo Total Focado</small><strong>${horasFmt}</strong></div>
    <div class="rel-box"><small>XP Ganho na Semana</small><strong>${xpSemana} XP</strong></div>
    <div class="rel-box"><small>📚 Estudos</small><strong>${porCategoria.Estudos} min</strong></div>
    <div class="rel-box"><small>💪 Exercícios</small><strong>${porCategoria.Exercícios} min</strong></div>
    <div class="rel-box"><small>💼 Trabalho / 🌱 Hábito</small><strong>${porCategoria.Trabalho + porCategoria.Hábito} min</strong></div>
  `;

  document.getElementById('modal-relatorio').classList.remove('oculto');
}

function exportarDiarioTXT() {
  if (diarioSessoes.length === 0) {
    mostrarToast('Nenhum registro no Diário de Bordo para exportar ainda.', '#f59e0b');
    return;
  }

  let texto = `=== DIÁRIO DE BORDO — ROTINA QUEST ===\nExportado em: ${new Date().toLocaleString('pt-BR')}\n\n`;
  diarioSessoes.forEach((s) => {
    const t = tarefas.find((item) => item.id === s.tarefa_id);
    const nomeTarefa = t ? t.titulo : 'Tarefa';
    texto += `[${formatarDataHoraBR(s.criado_em)}] ${nomeTarefa}\n${s.resumo}\n----------------------------------------\n`;
  });

  const blob = new Blob([texto], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `diario-rotina-quest-${getDataOffsetISO(0)}.txt`;
  a.click();
  URL.revokeObjectURL(url);
  mostrarToast('⬇️ Arquivo do Diário baixado!');
}

// =========================================================
// 9. MODO IMPREVISTO (+15m / +30m NAS PENDENTES DE HOJE)
// =========================================================
async function empurrarAgenda(minutos) {
  const diaHoje = getDiaSemanaOffset(0);
  const pendentesHoje = tarefas.filter((t) => {
    const reg = historicoHoje.find((h) => h.tarefa_id === t.id);
    return t.dias_semana.includes(diaHoje) && !(reg && reg.concluida);
  });

  if (pendentesHoje.length === 0) {
    mostrarToast('Nenhuma tarefa pendente hoje para empurrar.', '#f59e0b');
    return;
  }

  for (const t of pendentesHoje) {
    const novoHorario = somarMinutosHorario(t.horario_inicio.slice(0, 5), minutos);
    await db.from('tarefas').update({ horario_inicio: novoHorario }).eq('id', t.id);
    t.horario_inicio = novoHorario;
  }

  tarefas.sort((a, b) => a.horario_inicio.localeCompare(b.horario_inicio));
  renderizarTarefas();
  mostrarToast(`⏰ Tarefas pendentes empurradas em +${minutos} min!`);
}

// =========================================================
// 10. MODAL CRIAR / EDITAR TAREFA
// =========================================================
document.getElementById('btn-nova-tarefa').addEventListener('click', () => {
  document.getElementById('modal-tarefa-titulo').textContent = 'Nova Tarefa';
  document.getElementById('tarefa-id').value = '';
  document.getElementById('form-tarefa').reset();
  document.getElementById('tarefa-horario').value = '08:00';
  document.querySelectorAll('#dias-checkboxes input').forEach((cb) => (cb.checked = true));
  document.getElementById('modal-tarefa').classList.remove('oculto');
});

function abrirModalEditarTarefa(tarefaId) {
  const t = tarefas.find((item) => item.id === tarefaId);
  if (!t) return;

  document.getElementById('modal-tarefa-titulo').textContent = 'Editar Tarefa';
  document.getElementById('tarefa-id').value = t.id;
  document.getElementById('tarefa-titulo').value = t.titulo;
  document.getElementById('tarefa-categoria').value = t.categoria;
  document.getElementById('tarefa-horario').value = t.horario_inicio.slice(0, 5);
  document.getElementById('tarefa-duracao').value = t.duracao_minutos;
  document.getElementById('tarefa-xp').value = t.xp_recompensa;
  document.getElementById('tarefa-moedas').value = t.moedas_recompensa;
  document.getElementById('tarefa-link').value = t.link_material || '';
  document.getElementById('tarefa-notas').value = t.notas_roteiro || '';

  document.querySelectorAll('#dias-checkboxes input').forEach((cb) => {
    cb.checked = t.dias_semana.includes(cb.value);
  });

  document.getElementById('modal-tarefa').classList.remove('oculto');
}

document.getElementById('form-tarefa').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('tarefa-id').value;
  const diasMarcados = Array.from(document.querySelectorAll('#dias-checkboxes input:checked')).map((cb) => cb.value);

  if (diasMarcados.length === 0) {
    alert('Selecione pelo menos um dia da semana.');
    return;
  }

  const dados = {
    user_id: usuarioAtual.id,
    titulo: document.getElementById('tarefa-titulo').value.trim(),
    categoria: document.getElementById('tarefa-categoria').value,
    horario_inicio: document.getElementById('tarefa-horario').value,
    duracao_minutos: parseInt(document.getElementById('tarefa-duracao').value, 10),
    xp_recompensa: parseInt(document.getElementById('tarefa-xp').value, 10),
    moedas_recompensa: parseInt(document.getElementById('tarefa-moedas').value, 10),
    link_material: document.getElementById('tarefa-link').value.trim() || null,
    notas_roteiro: document.getElementById('tarefa-notas').value.trim() || null,
    dias_semana: diasMarcados
  };

  if (id) {
    await db.from('tarefas').update(dados).eq('id', id);
    mostrarToast('Tarefa atualizada!');
  } else {
    await db.from('tarefas').insert(dados);
    mostrarToast('Nova tarefa adicionada!');
  }

  fecharModal('modal-tarefa');
  await carregarTodosDados();
});

async function excluirTarefa(tarefaId) {
  if (!confirm('Deseja realmente excluir esta tarefa?')) return;
  await db.from('tarefas').delete().eq('id', tarefaId);
  mostrarToast('Tarefa excluída.', '#ef4444');
  await carregarTodosDados();
}

function fecharModal(id) {
  document.getElementById(id).classList.add('oculto');
}

// =========================================================
// 11. FILTROS POR DIA E CATEGORIA
// =========================================================
document.querySelectorAll('.filtro-dia').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filtro-dia').forEach((b) => b.classList.remove('ativo'));
    btn.classList.add('ativo');
    filtroDia = btn.dataset.dia;
    renderizarHUD();
    renderizarTarefas();
  });
});

document.querySelectorAll('.filtro-cat').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filtro-cat').forEach((b) => b.classList.remove('ativo'));
    btn.classList.add('ativo');
    filtroCategoria = btn.dataset.cat;
    renderizarTarefas();
  });
});

// =========================================================
// 12. CRONÔMETRO POMODORO INTEGRADO
// =========================================================
function atualizarDisplayPomodoro() {
  const min = String(Math.floor(pomoSegundos / 60)).padStart(2, '0');
  const seg = String(pomoSegundos % 60).padStart(2, '0');
  document.getElementById('pomo-display').textContent = `${min}:${seg}`;
}

function selecionarTarefaPomodoro(tarefaId) {
  const t = tarefas.find((item) => item.id === tarefaId);
  if (!t) return;
  pomoTarefaSelecionada = t;
  document.getElementById('pomo-tarefa-nome').textContent = `Focando em: ${t.titulo}`;
  pomoModo = 'FOCO';
  pomoSegundos = 25 * 60;
  document.getElementById('pomo-modo').textContent = '⏱️ FOCO (25 MIN)';
  atualizarDisplayPomodoro();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  mostrarToast(`🍅 Tarefa carregada no Pomodoro!`);
}

document.getElementById('btn-pomo-start').addEventListener('click', () => {
  if (pomoIntervalo) return;
  pomoIntervalo = setInterval(async () => {
    if (pomoSegundos > 0) {
      pomoSegundos--;
      atualizarDisplayPomodoro();
    } else {
      clearInterval(pomoIntervalo);
      pomoIntervalo = null;
      await concluirCicloPomodoro();
    }
  }, 1000);
});

document.getElementById('btn-pomo-pause').addEventListener('click', () => {
  clearInterval(pomoIntervalo);
  pomoIntervalo = null;
});

document.getElementById('btn-pomo-reset').addEventListener('click', () => {
  clearInterval(pomoIntervalo);
  pomoIntervalo = null;
  pomoSegundos = pomoModo === 'FOCO' ? 25 * 60 : 5 * 60;
  atualizarDisplayPomodoro();
});

document.getElementById('btn-pomo-toggle-modo').addEventListener('click', () => {
  clearInterval(pomoIntervalo);
  pomoIntervalo = null;
  if (pomoModo === 'FOCO') {
    pomoModo = 'PAUSA';
    pomoSegundos = 5 * 60;
    document.getElementById('pomo-modo').textContent = '☕ PAUSA CURTA (5 MIN)';
    document.getElementById('btn-pomo-toggle-modo').textContent = '⏱️ Foco (25m)';
  } else {
    pomoModo = 'FOCO';
    pomoSegundos = 25 * 60;
    document.getElementById('pomo-modo').textContent = '⏱️ FOCO (25 MIN)';
    document.getElementById('btn-pomo-toggle-modo').textContent = '☕ Pausa (5m)';
  }
  atualizarDisplayPomodoro();
});

async function concluirCicloPomodoro() {
  if (pomoModo === 'FOCO') {
    const bonusXP = 25;
    const bonusMoedas = 5;
    const novoXP = (perfil.xp_total || 0) + bonusXP;
    const novasMoedas = (perfil.moedas || 0) + bonusMoedas;

    await db.from('perfil_usuario').update({ xp_total: novoXP, moedas: novasMoedas }).eq('id', usuarioAtual.id);
    perfil.xp_total = novoXP;
    perfil.moedas = novasMoedas;

    if (pomoTarefaSelecionada) {
      const novosPomos = (pomoTarefaSelecionada.pomodoros_concluidos || 0) + 1;
      await db.from('tarefas').update({ pomodoros_concluidos: novosPomos }).eq('id', pomoTarefaSelecionada.id);
      pomoTarefaSelecionada.pomodoros_concluidos = novosPomos;
      renderizarTarefas();
      abrirModalDiario(pomoTarefaSelecionada.id, true);
    }

    renderizarHUD();
    renderizarRecompensas();
    dispararNotificacaoSistema(
      '🍅 Pomodoro Concluído!',
      `+${bonusXP} XP e +${bonusMoedas} moedas! Hora de fazer uma pausa de 5 min.`,
      'pomodoro'
    );
  } else {
    dispararNotificacaoSistema(
      '☕ Pausa Encerrada!',
      'Hora de voltar ao foco.',
      'pomodoro'
    );
  }
}

// =========================================================
// 13. LOJA DE RECOMPENSAS E ESCUDO DE OFENSIVA
// =========================================================
async function comprarEscudoOfensiva() {
  const custo = 100;
  if ((perfil.moedas || 0) < custo) {
    mostrarToast('Você precisa de 100 moedas para comprar um Escudo.', '#ef4444');
    return;
  }
  const novoSaldo = perfil.moedas - custo;
  const novosEscudos = (perfil.escudos_ofensiva || 0) + 1;

  await db
    .from('perfil_usuario')
    .update({ moedas: novoSaldo, escudos_ofensiva: novosEscudos })
    .eq('id', usuarioAtual.id);

  perfil.moedas = novoSaldo;
  perfil.escudos_ofensiva = novosEscudos;

  renderizarHUD();
  renderizarRecompensas();
  mostrarToast('🛡️ Escudo de Ofensiva adquirido!');
}

function renderizarRecompensas() {
  const grid = document.getElementById('lista-recompensas');
  const saldo = perfil ? perfil.moedas : 0;

  if (recompensas.length === 0) {
    grid.innerHTML = `<p style="color:#94a3b8;font-size:0.88rem;">Nenhum prêmio cadastrado. Clique em <strong>+ Criar Prêmio</strong> para adicionar o seu!</p>`;
    return;
  }

  grid.innerHTML = recompensas.map((r) => {
    const podeComprar = saldo >= r.custo_moedas;
    return `
      <div class="rec-card">
        <div class="rec-topo" style="justify-content:space-between;">
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="rec-icone">${r.icone}</span>
            <div>
              <div class="rec-titulo">${escaparHTML(r.titulo)}</div>
              <small style="color:#94a3b8;">Resgatado: ${r.vezes_resgatada || 0}x</small>
            </div>
          </div>
          <button class="btn-icone" onclick="excluirRecompensa('${r.id}')" title="Excluir prêmio" style="width:28px;height:28px;font-size:0.8rem;">🗑️</button>
        </div>
        <div class="rec-rodape">
          <span style="color:#fcd34d;font-weight:700;">🪙 ${r.custo_moedas}</span>
          <button class="btn-resgatar" ${podeComprar ? '' : 'disabled'} onclick="resgatarRecompensa('${r.id}')">
            Resgatar
          </button>
        </div>
      </div>
    `;
  }).join('');
}

async function excluirRecompensa(recId) {
  if (!confirm('Deseja excluir este prêmio da loja?')) return;
  await db.from('recompensas').delete().eq('id', recId);
  mostrarToast('Prêmio excluído.', '#ef4444');
  await carregarTodosDados();
}

async function resgatarRecompensa(recId) {
  const rec = recompensas.find((r) => r.id === recId);
  if (!rec || perfil.moedas < rec.custo_moedas) return;

  const novoSaldo = perfil.moedas - rec.custo_moedas;
  const novasVezes = (rec.vezes_resgatada || 0) + 1;

  await db.from('perfil_usuario').update({ moedas: novoSaldo }).eq('id', usuarioAtual.id);
  await db.from('recompensas').update({ vezes_resgatada: novasVezes }).eq('id', rec.id);

  perfil.moedas = novoSaldo;
  rec.vezes_resgatada = novasVezes;

  renderizarHUD();
  renderizarRecompensas();
  mostrarToast(`🎉 Recompensa resgatada: ${rec.titulo}!`);
}

document.getElementById('btn-nova-recompensa').addEventListener('click', () => {
  document.getElementById('form-recompensa').reset();
  document.getElementById('modal-recompensa').classList.remove('oculto');
});

document.getElementById('form-recompensa').addEventListener('submit', async (e) => {
  e.preventDefault();
  await db.from('recompensas').insert({
    user_id: usuarioAtual.id,
    icone: document.getElementById('rec-icone').value.trim(),
    titulo: document.getElementById('rec-titulo').value.trim(),
    custo_moedas: parseInt(document.getElementById('rec-custo').value, 10)
  });
  fecharModal('modal-recompensa');
  mostrarToast('Novo prêmio adicionado à loja!');
  await carregarTodosDados();
});

// Iniciar app
verificarSessao();
