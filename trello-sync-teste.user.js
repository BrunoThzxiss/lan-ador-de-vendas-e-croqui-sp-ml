// ==UserScript==
// @name         Vendas → Trello (ML + Shopee)
// @namespace    vendas-trello
// @version      3.8.6
// @match        https://*.mercadolivre.com.br/vendas/omni/*
// @match        https://*.mercadolibre.com.br/vendas/omni/*
// @match        https://seller.shopee.com.br/portal/sale/*
// @grant        GM_setValue
// @grant        GM_getValue
// @updateURL    https://raw.githubusercontent.com/flagbrasilecomerce-afk/lan-ador-de-vendas-e-croqui-sp-ml/main/trello-sync-teste.user.js
// @downloadURL  https://raw.githubusercontent.com/flagbrasilecomerce-afk/lan-ador-de-vendas-e-croqui-sp-ml/main/trello-sync-teste.user.js
// ==/UserScript==
// v3.8.6: ML sem etiquetas Mais compras/Sem logo (inclusive retroativas); IDs manuais validados no quadro.
// v2.4: detecção de kits ("N UNIDADES" no título / "-NUNI" no SKU / "KIT COM N")
//       — TOTAL do card conta unidades reais (espelha trello-sync v1.5 da empresa).
// v3.2: ML mudou o layout da página de vendas (out/2026).
//       — Título do card (ML) agora é o Nick (.sc-buyer-identification__nickname).
//       — "Identificador do envio" entra na descrição do card (ML).
//       — SKU lido de .sc-sku-copy__display-value (o texto antigo vinha duplicado).
//       — Shopee e demais funções: sem alteração.
// v3.3: dedup reforçado para cards criados na mão (etiqueta MANUAL, só o link do chat):
//       o ID da venda é indexado também como sequência numérica pura, e o console (F12)
//       lista quais vendas foram puladas e em qual card foram achadas.
// v3.4: Shopee — datas de vencimento à prova de página traduzida / formato MM/DD:
//         • detecta tradução do navegador (Chrome/Edge) e avisa antes de criar;
//           no automático, para e mostra o aviso em vez de criar cards errados;
//         • descobre o formato (DD/MM × MM/DD) olhando todas as datas da página
//           e, se ainda ficar em dúvida, confere qual leitura faz sentido (data
//           próxima de hoje); vendas com data incerta aparecem com ⚠️ no preview.
//       Preview (ML e Shopee) — caixa de seleção em cada venda, filtro de texto e
//         "Marcar/Desmarcar todos". As já existentes no Trello ficam recolhidas e
//         desmarcadas: marque uma para readicionar só ela.
// v3.5: ML — consulta o nome de exibição na timeline; título = Nome, descrição = Nome + Comprador.
//       Mantém username para Mais Compras, ID da venda para dedup e Shopee sem mudanças.
// v3.8.3: histórico V2 compartilhado, sincronização incremental por intervalo,
//         blocos compactados de novas vendas e cache dos blocos técnicos.
// v3.8.2: modo rápido de dedup — ativos/arquivados em paralelo, histórico local
//         limitado, sem varrer todo o arquivo nem consultar a API antes de cada POST.
// v3.8.1: dedup ML/Shopee — leitura completa (ativos + arquivados),
//         paginação segura, conferência antes de POST, trava por quadro/aba e readição individual.
// v3.8.0: Shopee — valida itens pela mesma API do destinatário; sinaliza falhas.
// v3.7.1: ML — prioriza o ID do chat e extrai Quem recebe do menor elemento HTML.
//         Método validado no console; Shopee e demais funções inalteradas.
// v3.7.0: ML — consulta Quem recebe nos detalhes da venda ao criar o card.
//         Mantém Nome (exibição), Comprador (username) e título; Shopee inalterada.
// v3.6.1: corrige ID interno no href do próprio card Shopee.
// v3.6.0: Shopee — nome do destinatário na descrição (Nome + Comprador), título continua username.
//         Consulta apenas na criação do card; fallback mantém descrição original se a consulta falhar.

(function () {
  'use strict';

  // Canal de teste v3.8.4; não substituir o arquivo estável sem validação.
  // Guard: não rodar em páginas de mensagens
  if (location.pathname.includes('/mensagens')) return;

  // ─── Credenciais (salvas localmente no Tampermonkey) ─────────
  function getCreds() {
    return {
      API_KEY:              GM_getValue('API_KEY', ''),
      API_TOKEN:            GM_getValue('API_TOKEN', ''),
      LABEL_RECLAM:         GM_getValue('LABEL_RECLAM', ''),
      BOARD_ID_ML:          GM_getValue('BOARD_ID_ML', ''),
      BOARD_ID_SHOPEE:      GM_getValue('BOARD_ID_SHOPEE', ''),
      LABEL_RECLAM_SHOPEE:  GM_getValue('LABEL_RECLAM_SHOPEE', ''),
      LABEL_MAIS_SHOPEE:    GM_getValue('LABEL_MAIS_SHOPEE', ''),
      LABEL_SEM_LOGO_SHOPEE: GM_getValue('LABEL_SEM_LOGO_SHOPEE', ''),
      // ── Automação (separado por plataforma) ──
      AUTO_INTERVALO:       GM_getValue(`AUTO_INTERVALO_${PLATAFORMA}`, GM_getValue('AUTO_INTERVALO', '0')),
      ULTIMA_LISTA:         GM_getValue(`ULTIMA_LISTA_${PLATAFORMA}`, ''),
      AUTO_LISTA_NOME:      GM_getValue(`AUTO_LISTA_NOME_${PLATAFORMA}`, ''),
      HIST_AUTO:           GM_getValue(`HIST_AUTO_${PLATAFORMA}`, true),
    };
  }

  function credsFaltando(c) {
    return !c.API_KEY || !c.API_TOKEN || !c.BOARD_ID_ML || !c.BOARD_ID_SHOPEE;
  }

  function mostrarSetup(aoSalvar) {
    document.getElementById('__vt_setup__')?.remove();

    const overlay = document.createElement('div');
    overlay.id = '__vt_setup__';
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '999999',
      background: 'rgba(0,0,0,0.7)', display: 'flex',
      alignItems: 'center', justifyContent: 'center',
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
      background: '#111', border: '1px solid #333', borderRadius: '16px',
      padding: '28px 32px', width: '440px', maxHeight: '85vh', overflowY: 'auto',
      fontFamily: 'monospace', fontSize: '13px', color: '#f0f0f0',
      boxShadow: '0 8px 40px rgba(0,0,0,.9)',
    });

    const titulo = document.createElement('div');
    titulo.textContent = '⚙️ Configuração — Vendas → Trello';
    Object.assign(titulo.style, { fontWeight: 'bold', fontSize: '15px', marginBottom: '6px', color: '#ffe000' });
    box.appendChild(titulo);

    // Indicador da plataforma atual
    const platInd = document.createElement('div');
    platInd.textContent = `📌 Plataforma detectada: ${PLATAFORMA.toUpperCase()} → Board: ${cfg.BOARD_ID || '(vazio)'}`;
    Object.assign(platInd.style, {
      fontSize: '10px', color: PLATAFORMA === 'shopee' ? '#ee4d2d' : '#ffe000',
      background: '#1a1a1a', borderRadius: '6px', padding: '4px 8px',
      marginBottom: '14px', border: '1px solid #333',
    });
    box.appendChild(platInd);

    const sub = document.createElement('div');
    sub.textContent = 'Preencha uma vez. Fica salvo só no seu Tampermonkey.';
    Object.assign(sub.style, { color: '#888', fontSize: '11px', marginBottom: '20px' });
    box.appendChild(sub);

    const creds = getCreds();

    // ── Campos de credenciais ──
    const campos = [
      { key: 'API_KEY',         label: 'Trello API Key',               placeholder: '32 caracteres',  hint: 'Acesse trello.com/power-ups/admin' },
      { key: 'API_TOKEN',       label: 'Trello Token',                 placeholder: '64 caracteres',  hint: 'Gerado na mesma página da API Key' },
      { key: 'BOARD_ID_ML',     label: 'Board ID — Mercado Livre',     placeholder: 'ex: oCfs01Yk',   hint: 'URL do quadro: trello.com/b/oCfs01Yk/nome' },
      { key: 'BOARD_ID_SHOPEE', label: 'Board ID — Shopee',            placeholder: 'ex: fvvPPcP3',   hint: 'URL do quadro: trello.com/b/fvvPPcP3/nome' },
    ];

    const camposLabelsML = [
      { key: 'LABEL_RECLAM',    label: 'Etiq. Reclamação (ML)',         placeholder: 'detectada pelo nome', hint: 'Deixe vazio: acha sozinho pelo nome no quadro' },
    ];

    const camposLabelsShopee = [
      { key: 'LABEL_RECLAM_SHOPEE', label: 'Etiq. Reclamação (Shopee)',  placeholder: 'detectada pelo nome', hint: 'Deixe vazio: acha sozinho pelo nome no quadro' },
      { key: 'LABEL_MAIS_SHOPEE',   label: 'Etiq. Mais Compras (Shopee)', placeholder: 'detectada pelo nome', hint: 'Deixe vazio: acha sozinho pelo nome no quadro' },
      { key: 'LABEL_SEM_LOGO_SHOPEE', label: 'Etiq. Sem Logo (Shopee)',   placeholder: 'detectada pelo nome', hint: 'Deixe vazio: acha sozinho a etiqueta "sem logo"' },
    ];

    const inputs = {};

    function addSeparator(texto) {
      const sep = document.createElement('div');
      sep.textContent = texto;
      Object.assign(sep.style, {
        fontSize: '11px', color: '#ffe000', fontWeight: 'bold', letterSpacing: '.1em',
        textTransform: 'uppercase', margin: '18px 0 12px', paddingBottom: '6px',
        borderBottom: '1px solid #333',
      });
      box.appendChild(sep);
    }

    function addCampos(lista) {
      lista.forEach(({ key, label, placeholder, hint }) => {
        const lbl = document.createElement('div');
        lbl.textContent = label;
        Object.assign(lbl.style, { fontSize: '10px', color: '#aaa', letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: '5px' });
        box.appendChild(lbl);

        const inp = document.createElement('input');
        inp.type = key.includes('TOKEN') ? 'password' : 'text';
        inp.placeholder = placeholder;
        inp.value = creds[key] || '';
        Object.assign(inp.style, {
          width: '100%', padding: '9px 12px', background: '#1a1a1a',
          border: '1px solid #333', borderRadius: '7px', color: '#fff',
          fontFamily: 'monospace', fontSize: '12px', marginBottom: '4px',
          outline: 'none', boxSizing: 'border-box',
        });
        box.appendChild(inp);
        if (hint) {
          const h = document.createElement('div');
          h.textContent = '→ ' + hint;
          Object.assign(h.style, { fontSize: '10px', color: '#666', marginBottom: '12px', fontFamily: 'monospace' });
          box.appendChild(h);
        }
        inputs[key] = inp;
      });
    }

    // Credenciais base
    addCampos(campos);

    // Labels ML
    addSeparator('🏷️ Etiquetas — Mercado Livre');
    addCampos(camposLabelsML);

    // Labels Shopee
    addSeparator('🏷️ Etiquetas — Shopee');
    addCampos(camposLabelsShopee);

    // ── Automação ──
    addSeparator(`🤖 Automação — ${PLATAFORMA.toUpperCase()}`);

    // Intervalo
    const lblAuto = document.createElement('div');
    lblAuto.textContent = 'Intervalo entre execuções (segundos)';
    Object.assign(lblAuto.style, { fontSize: '10px', color: '#aaa', letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: '5px' });
    box.appendChild(lblAuto);

    const autoRow = document.createElement('div');
    Object.assign(autoRow.style, { display: 'flex', gap: '6px', marginBottom: '4px' });

    const inpAuto = document.createElement('input');
    inpAuto.type = 'number';
    inpAuto.min = '0';
    inpAuto.placeholder = '0 = desligado';
    inpAuto.value = creds.AUTO_INTERVALO || '0';
    Object.assign(inpAuto.style, {
      flex: '1', padding: '9px 12px', background: '#1a1a1a',
      border: '1px solid #333', borderRadius: '7px', color: '#fff',
      fontFamily: 'monospace', fontSize: '12px', boxSizing: 'border-box', outline: 'none',
    });
    autoRow.appendChild(inpAuto);
    inputs._inpAuto = inpAuto;

    // Botões de atalho
    [30, 60, 300, 600].forEach(seg => {
      const b = document.createElement('button');
      b.textContent = seg < 60 ? `${seg}s` : `${seg/60}m`;
      Object.assign(b.style, {
        padding: '6px 10px', background: '#222', border: '1px solid #444',
        borderRadius: '6px', color: '#ccc', cursor: 'pointer', fontFamily: 'monospace',
        fontSize: '11px',
      });
      b.addEventListener('click', (e) => { e.preventDefault(); inpAuto.value = seg; });
      autoRow.appendChild(b);
    });
    box.appendChild(autoRow);

    const hAuto = document.createElement('div');
    hAuto.textContent = '→ 0 = desligado. ▶ inicia com 5 min se não houver intervalo. ⏸ pausa.';
    Object.assign(hAuto.style, { fontSize: '10px', color: '#666', marginBottom: '12px', fontFamily: 'monospace' });
    box.appendChild(hAuto);

    // Lista padrão para auto-run
    const lblLista = document.createElement('div');
    lblLista.textContent = 'Lista padrão (destino dos cards)';
    Object.assign(lblLista.style, { fontSize: '10px', color: '#aaa', letterSpacing: '.08em', textTransform: 'uppercase', marginBottom: '5px' });
    box.appendChild(lblLista);

    const listaRow = document.createElement('div');
    Object.assign(listaRow.style, { display: 'flex', gap: '6px', marginBottom: '4px' });

    const selLista = document.createElement('select');
    selLista.id = '__vt_sel_lista__';
    Object.assign(selLista.style, {
      flex: '1', padding: '9px 12px', background: '#1a1a1a',
      border: '1px solid #333', borderRadius: '7px', color: '#fff',
      fontFamily: 'monospace', fontSize: '12px', boxSizing: 'border-box', cursor: 'pointer',
    });
    const optPlaceholder = document.createElement('option');
    optPlaceholder.textContent = '— Clique "Buscar" para carregar —';
    optPlaceholder.value = '';
    selLista.appendChild(optPlaceholder);
    listaRow.appendChild(selLista);

    const btnBuscar = document.createElement('button');
    btnBuscar.textContent = '🔍 Buscar';
    Object.assign(btnBuscar.style, {
      padding: '6px 14px', background: '#222', border: '1px solid #444',
      borderRadius: '6px', color: '#ccc', cursor: 'pointer', fontFamily: 'monospace',
      fontSize: '11px', whiteSpace: 'nowrap',
    });
    btnBuscar.addEventListener('click', async (e) => {
      e.preventDefault();
      const k = inputs.API_KEY.value.trim();
      const t = inputs.API_TOKEN.value.trim();
      const boardML = inputs.BOARD_ID_ML.value.trim();
      const boardSP = inputs.BOARD_ID_SHOPEE.value.trim();
      const boardId = PLATAFORMA === 'ml' ? boardML : boardSP;
      if (!k || !t || !boardId) {
        btnBuscar.textContent = '❌ Preencha creds';
        setTimeout(() => btnBuscar.textContent = '🔍 Buscar', 2000);
        return;
      }
      btnBuscar.textContent = '⏳...';
      try {
        const res = await fetch(`https://api.trello.com/1/boards/${boardId}/lists?key=${k}&token=${t}`);
        const listas = await res.json();
        selLista.innerHTML = '';
        const savedNome = creds.AUTO_LISTA_NOME || '';
        listas.filter(l=>!listaTecnica(l)).forEach(l => {
          const o = document.createElement('option');
          o.value = l.name; o.textContent = l.name;
          if (l.name === savedNome) o.selected = true;
          selLista.appendChild(o);
        });
        btnBuscar.textContent = `✔ ${listas.length} listas`;
      } catch {
        btnBuscar.textContent = '❌ Erro';
        setTimeout(() => btnBuscar.textContent = '🔍 Buscar', 2000);
      }
    });
    listaRow.appendChild(btnBuscar);
    box.appendChild(listaRow);

    const hLista = document.createElement('div');
    hLista.textContent = '→ Lista onde os cards serão criados automaticamente. Busque e selecione pelo nome.';
    Object.assign(hLista.style, { fontSize: '10px', color: '#666', marginBottom: '12px', fontFamily: 'monospace' });
    box.appendChild(hLista);
    inputs._selLista = selLista;

    addSeparator('Histórico compartilhado');
    const histAuto = document.createElement('input');
    histAuto.type = 'checkbox'; histAuto.checked = creds.HIST_AUTO !== false;
    const histLabel = document.createElement('label');
    Object.assign(histLabel.style,{display:'flex',gap:'8px',alignItems:'center',marginBottom:'10px',color:'#ddd'});
    histLabel.append(histAuto,document.createTextNode('Sincronizar histórico ao abrir a página'));
    box.appendChild(histLabel);
    const histInfo=document.createElement('div');
    histInfo.textContent='Mesmo desligado, todo lançamento exige histórico validado. O botão Histórico sincroniza manualmente.';
    Object.assign(histInfo.style,{fontSize:'10px',color:'#888',marginBottom:'10px'});
    box.appendChild(histInfo);

    // ── Botões ──
    const btnRow = document.createElement('div');
    Object.assign(btnRow.style, { display: 'flex', gap: '10px', marginTop: '16px' });

    const btnSalvar = document.createElement('button');
    btnSalvar.textContent = '💾 Salvar';
    Object.assign(btnSalvar.style, {
      flex: '1', padding: '11px', background: '#ffe000', border: 'none',
      borderRadius: '7px', fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace', fontSize: '13px',
    });
    btnSalvar.addEventListener('click', () => {
      const ok = inputs.API_KEY.value.trim() && inputs.API_TOKEN.value.trim() &&
                 inputs.BOARD_ID_ML.value.trim() && inputs.BOARD_ID_SHOPEE.value.trim();
      if (!ok) {
        ['API_KEY','API_TOKEN','BOARD_ID_ML','BOARD_ID_SHOPEE'].forEach(k => {
          inputs[k].style.borderColor = !inputs[k].value.trim() ? '#f87171' : '#333';
        });
        return;
      }
      // Salvar campos de texto
      ['API_KEY','API_TOKEN','BOARD_ID_ML','BOARD_ID_SHOPEE',
       'LABEL_RECLAM',
       'LABEL_RECLAM_SHOPEE','LABEL_MAIS_SHOPEE','LABEL_SEM_LOGO_SHOPEE'
      ].forEach(key => GM_setValue(key, inputs[key].value.trim()));
      _etqCache = null; // config mudou: refaz a resolução das etiquetas

      // Salvar automação (por plataforma)
      GM_setValue(`AUTO_INTERVALO_${PLATAFORMA}`, inpAuto.value.trim() || '0');
      GM_setValue(`HIST_AUTO_${PLATAFORMA}`, histAuto.checked);

      if (selLista.value) GM_setValue(`AUTO_LISTA_NOME_${PLATAFORMA}`, selLista.value);

      overlay.remove();
      if(!(parseInt(inpAuto.value)>0)&&autoArmado())pararAuto();
      atualizarBotaoAuto();atualizarBtnControle();
      if (histAuto.checked) iniciarSincronizacaoFundo(true);
      if (aoSalvar) aoSalvar();
    });
    btnRow.appendChild(btnSalvar);

    const btnFechar = document.createElement('button');
    btnFechar.textContent = 'Fechar';
    Object.assign(btnFechar.style, {
      padding: '11px 18px', background: 'transparent', border: '1px solid #333',
      borderRadius: '7px', color: '#888', cursor: 'pointer', fontFamily: 'monospace', fontSize: '13px',
    });
    btnFechar.addEventListener('click', () => overlay.remove());
    btnRow.appendChild(btnFechar);

    box.appendChild(btnRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
  }
  // ──────────────────────────────────────────────────────────────

  const PLATAFORMA = location.hostname.includes('shopee') ? 'shopee' : 'ml';

  const CFG = {
    ml: {
      get BOARD_ID()  { return getCreds().BOARD_ID_ML; },
      FILTRO_LISTAS: l => l.name.toLowerCase().includes('comprou'),
      BTN_COR:       '#ffe000',
      BTN_TEXTO_COR: '#000',
      ACCENT:        '#ffe000',
      LABEL:         'ML → Trello',
    },
    shopee: {
      get BOARD_ID()  { return getCreds().BOARD_ID_SHOPEE; },
      FILTRO_LISTAS: l => ['comprou','entregar','entragar'].some(f => l.name.toLowerCase().includes(f)),
      BTN_COR:       '#ee4d2d',
      BTN_TEXTO_COR: '#fff',
      ACCENT:        '#ee4d2d',
      LABEL:         'Shopee → Trello',
    },
  };

  const cfg = CFG[PLATAFORMA];
  const UI_ID  = '__vt_ui__';
  const BTN_ID = '__vt_btn__';

  // ─── Helpers UI ───────────────────────────────────────────────
  function rm() { document.getElementById(UI_ID)?.remove(); }

  function el(tag, styles = {}, text = '') {
    const e = document.createElement(tag);
    Object.assign(e.style, styles);
    if (text) e.textContent = text;
    return e;
  }

  function mkBtn(texto, css = {}) {
    return el('button', {
      width: '100%', padding: '11px', border: 'none', borderRadius: '7px',
      fontWeight: 'bold', cursor: 'pointer', fontFamily: 'monospace',
      fontSize: '13px', marginTop: '8px', ...css,
    }, texto);
  }

  function formatarData(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  function criarUI() {
    rm();
    const ui = document.createElement('div');
    ui.id = UI_ID;
    Object.assign(ui.style, {
      position: 'fixed', left: '20px', zIndex: '999991',
      background: '#111', border: '1px solid #2a2a2a', borderRadius: '14px',
      padding: '20px 24px', width: '360px', fontFamily: 'monospace', fontSize: '13px',
      boxShadow: '0 8px 40px rgba(0,0,0,.8)', color: '#f0f0f0',
    });
    // v3.0: em vez de um bottom fixo (que cobria o indicador quando ele
    // aparecia), mede a altura real da coluna de botões e se coloca acima dela.
    const colunaBtn = document.getElementById(BTN_ID + '_wrap');
    const alturaColuna = colunaBtn ? colunaBtn.offsetHeight : 44;
    ui.style.bottom = (20 + alturaColuna + 12) + 'px';

    document.body.appendChild(ui);
    return ui;
  }

  function showLoading(msg) {
    const ui = criarUI();
    ui.appendChild(el('div', { color: cfg.ACCENT, fontWeight: 'bold', marginBottom: '8px' }, `⏳ ${msg}`));
    ui.appendChild(el('div', { color: '#999', fontSize: '12px' }, 'Aguarde...'));
  }

  function showMsg(titulo, msg, cor) {
    const ui = criarUI();
    ui.appendChild(el('div', { color: cor || cfg.ACCENT, fontWeight: 'bold', marginBottom: '8px' }, titulo));
    ui.appendChild(el('div', { color: '#999', fontSize: '12px', marginBottom: '14px' }, msg));
    const b = mkBtn('Fechar', { background: 'transparent', border: '1px solid #2a2a2a', color: '#888' });
    b.addEventListener('click', rm);
    ui.appendChild(b);
  }

  // ─── Mais compras ─────────────────────────────────────────────
  // Tamanho mínimo do nome pra valer como cliente — evita que card com nome
  // curto/lixo ("ana", "-", "x") case com meio mundo. Mesmo critério do chat.
  const MIN_NOME = 4;

  // Nome do cliente normalizado, para comparar pedido novo × card existente.
  // 1) A equipe renomeia o card pra "PREFIXO - Nome do Cliente", então corta
  //    tudo antes do primeiro " - " (mesmo critério do painel de chat).
  // 2) Tira acento e espaço duplo: "JOSÉ  SILVA" e "jose silva" são o mesmo.
  function nomeCliente(nome) {
    const partes = (nome || '').split(' - ');
    const base = partes.length > 1 ? partes.slice(1).join(' - ') : (nome || '');
    return base
      .normalize('NFD').replace(/\p{Diacritic}/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // v3.8.4: só quantidades reais >= 2 ou compras do mesmo comprador em 48h.
  const JANELA_COMPRAS = 48 * 3600000;
  const MESES_COMPRA = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
  function horaCompraBR(d,m,y,h,min) {
    if (![d,m,y,h,min].every(Number.isInteger) || y<2000 || y>2100 || m<1 || m>12 || d<1 || d>31 || h<0 || h>23 || min<0 || min>59) return null;
    const u=Date.UTC(y,m-1,d,h,min);
    const check=new Date(u);
    if(check.getUTCDate()!==d || check.getUTCMonth()!==m-1) return null;
    return u+3*3600000;
  }
  function dataCompraTexto(texto, agora=Date.now()) {
    const t=String(texto||'').toLowerCase().trim().replace(/\\+$/,'').trim();
    let x=t.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})\s*(?:[-,]|às)?\s*(\d{1,2}):(\d{2})(?:\s*hs?)?$/i);
    if(x) return horaCompraBR(+x[1],+x[2],+x[3],+x[4],+x[5]);
    x=t.match(/^(\d{1,2})\s*(?:de\s+)?([a-zç]{3,})\.?(?:\s+(?:de\s+)?(\d{4}))?\s*(?:[-,]|às)?\s*(\d{1,2}):(\d{2})(?:\s*hs?)?$/i);
    if(!x)return null;
    const m=MESES_COMPRA.indexOf(x[2].slice(0,3))+1;
    const ano=new Date(agora-3*3600000).getUTCFullYear();
    let ts=horaCompraBR(+x[1],m,x[3]?+x[3]:ano,+x[4],+x[5]);
    if(ts!==null&&!x[3]&&ts>agora+5*60000)ts=horaCompraBR(+x[1],m,ano-1,+x[4],+x[5]);
    return ts;
  }
  function formatarCompra(ts) {
    if(!Number.isFinite(ts))return '';
    const d=new Date(ts-3*3600000);
    const z=n=>String(n).padStart(2,'0');
    return z(d.getUTCDate())+'/'+z(d.getUTCMonth()+1)+'/'+d.getUTCFullYear()+' - '+z(d.getUTCHours())+':'+z(d.getUTCMinutes());
  }
  function dataCompraCard(c) {
    const desc=String(c.desc||'');
    const texto=desc.match(/^\s*(?:\*\*)?(?:Data da compra|Data):(?:\*\*)?\s*([^\r\n]+)/im)?.[1]?.trim();
    const criado=/^[a-f0-9]{24}$/i.test(c.id||'')?parseInt(c.id.slice(0,8),16)*1000:null;
    return dataCompraTexto(texto,criado||Date.now());
  }
  function pedidoDoCard(c) {
    return String(c.desc||'').match(/^\s*(?:\*\*)?(?:ID do Pedido|Pedido):(?:\*\*)?\s*#?([A-Z0-9]{10,30})\b/im)?.[1]?.toUpperCase()||'';
  }
  function idCompra(p) {
    return [p.pedidoId,p.orderId,p._chave].map(v=>String(v||'').trim().replace(/^#\s*/,'')).find(v=>/^[A-Z0-9]{10,30}$/i.test(v))?.toUpperCase()||'';
  }
  function quantidadeReal(p) {
    const n=parseInt(p.totalQtd);
    return Number.isFinite(n)&&n>=0?n:0;
  }
  function marcarMaisCompras(candidatos,cardsPorCliente) {
    // ML: cada pedido possui chat próprio; nunca marcar compras relacionadas.
    if(PLATAFORMA==='ml')return candidatos.map(p=>({...p,_cliente:nomeCliente(p.comprador||p.nome),_anteriores:[],maisCompras:false}));
    return candidatos.map(p=>{
      const n=nomeCliente(p.comprador||p.nome);
      const ts=Number.isFinite(p.compraEm)?p.compraEm:dataCompraTexto(p.data);
      const id=idCompra(p);
      const anteriores=n.length>=MIN_NOME&&Number.isFinite(ts)
        ? (cardsPorCliente.get(n)||[]).filter(c=>c.pedido!==id&&Number.isFinite(c.compraEm)&&Math.abs(c.compraEm-ts)<=JANELA_COMPRAS)
        : [];
      // Não rotular por compras antigas ou por datas ausentes. Na mesma leva,
      // cada venda é indexada após o POST; o segundo pedido marca o primeiro.
      return {...p,_cliente:n,_anteriores:anteriores,maisCompras:quantidadeReal(p)>=2||anteriores.length>0};
    });
  }

  // ─── Etiquetas ────────────────────────────────────────────────
  // Nomes como aparecem no quadro. Mesma convenção dos painéis de chat, que
  // nunca precisaram de ID configurado — acham a etiqueta pelo nome.
  const ETQ_NOMES = {
    mais:    'mais compras',
    semLogo: 'sem logo',
    reclam:  'reclama',      // pega "Reclamação" e "Reclamacao"
  };

  function normTxt(s) {
    return (s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
  }

  // IDs manuais só ganham prioridade se pertencerem ao quadro e ao nome esperado.
  // Sem confirmação, nenhuma etiqueta incorreta pode ser aplicada.
  function escolherEtiquetas(manual, doQuadro) {
    const lista = Array.isArray(doQuadro) ? doQuadro : [];
    const resolver = campo => {
      const a = normTxt(ETQ_NOMES[campo]);
      const candidatas = lista.filter(l => l && l.id && normTxt(l.name).includes(a));
      const desejada = String(manual[campo] || '').trim();
      if (desejada) {
        const validada = candidatas.find(l => l.id === desejada);
        if (validada) return validada.id;
        console.warn('[VT] ID manual de etiqueta não corresponde ao quadro/nome esperado:', campo);
      }
      return candidatas[0]?.id || '';
    };
    return {
      mais:    PLATAFORMA==='ml' ? '' : resolver('mais'),
      semLogo: PLATAFORMA==='ml' ? '' : resolver('semLogo'),
      reclam:  resolver('reclam'),
    };
  }

  // Quais cards ANTIGOS precisam ganhar etiqueta, e quais. Só devolve o que está
  // faltando — card que já tem as duas não entra, pra não gastar requisição.
  function alvosRetroativos(novos, labelMais, labelSemLogo) {
    const alvos = new Map(); // cardId -> [labelId]
    novos.filter(p => p.maisCompras).forEach(p => {
      (p._anteriores || []).filter(c=>!c.closed).forEach(c => {
        const faltando = [labelMais, labelSemLogo]
          .filter(l => l && !(c.idLabels || []).includes(l));
        if (!faltando.length) return;
        const atual = alvos.get(c.id) || [];
        faltando.forEach(l => { if (!atual.includes(l)) atual.push(l); });
        alvos.set(c.id, atual);
      });
    });
    return alvos;
  }

  // Resolve as etiquetas do quadro da plataforma atual, uma vez por execução.
  let _etqCache = null;
  async function resolverEtiquetas() {
    if (_etqCache) return _etqCache;
    const c = getCreds();
    const manual = PLATAFORMA === 'ml'
      ? { reclam: c.LABEL_RECLAM }
      : { mais: c.LABEL_MAIS_SHOPEE, semLogo: c.LABEL_SEM_LOGO_SHOPEE, reclam: c.LABEL_RECLAM_SHOPEE };

    let doQuadro = [];
    try {
      const res = await fetch(
        `https://api.trello.com/1/boards/${cfg.BOARD_ID}/labels?fields=name&key=${c.API_KEY}&token=${c.API_TOKEN}`
      );
      if (res.ok) doQuadro = await res.json();
    } catch { /* sem confirmação do quadro, não aplicar IDs manuais */ }

    _etqCache = escolherEtiquetas(manual, doQuadro);
    return _etqCache;
  }

  // Trello: nunca substituir uma leitura de TODOS por uma leitura de ativos.
  const LIMITE_CARDS = 1000;
  const pausaTrello = ms => new Promise(r => setTimeout(r, ms));
  const chaveDedup = k => /^https?:\/\//i.test(String(k || ''))
    ? String(k).trim() : String(k || '').trim().toUpperCase();
  function chavesPedido(p) {
    return [...new Set([p._chave, p.pedidoId,
      String(p.orderId || '').match(/^\s*#?(\d{10,})\s*$/)?.[1]]
      .filter(Boolean).map(chaveDedup))];
  }
  function encontrarChave(p, dados) {
    const chaves = chavesPedido(p).filter(k => dados.existentes.has(k));
    return chaves.find(k => dados.arquivados.has(k)) || chaves[0];
  }
  function idsPedido(p, dados) {
    return new Set(chavesPedido(p).flatMap(k => [...(dados.idsPorChave.get(k) || [])]));
  }

  // Amostra atual de ativos e arquivados, em paralelo. O histórico V2 e a
  // consulta incremental completa complementam esta amostra.
  async function getAmostraAtual(boardId = cfg.BOARD_ID) {
    const { API_KEY, API_TOKEN } = getCreds();
    const base = `https://api.trello.com/1/boards/${encodeURIComponent(boardId)}/cards`;
    async function consultar(filtro) {
      const q = new URLSearchParams({ fields: 'id,name,desc,idLabels,closed,idList', limit: String(LIMITE_CARDS),
        key: API_KEY, token: API_TOKEN });
      const opcoes = () => ({ cache: 'no-store', signal: AbortSignal.timeout(15000) });
      let res = await fetch(`${base}/${filtro}?${q}`, opcoes());
      if ([400, 404, 405].includes(res.status)) {
        q.set('filter', filtro);
        res = await fetch(`${base}?${q}`, opcoes());
      }
      if (!res.ok) throw new Error(`Consulta Trello (${filtro}): HTTP ${res.status}`);
      const cards = await res.json();
      if (!Array.isArray(cards) || cards.some(c => !validarCardRemoto(c)))
        throw new Error(`Resposta inválida do Trello (${filtro}).`);
      if (cards.some(c => c.closed !== (filtro === 'closed')))
        throw new Error(`Trello não respeitou o filtro ${filtro}.`);
      return cards;
    }
    const [ativos, arquivados] = await Promise.all([consultar('open'), consultar('closed')]);
    const limitado = ativos.length >= LIMITE_CARDS || arquivados.length >= LIMITE_CARDS;
    if (limitado) console.log('[VT] Amostra atual limitada; histórico compartilhado cobre os registros anteriores.');
    return { cards: [...new Map([...ativos, ...arquivados].map(c => [c.id, c])).values()], limitado,
      ativos: ativos.length, arquivados: arquivados.length };
  }

  // Histórico compartilhado V2: snapshot legado imutável + deltas compactados.
  const LISTA_HIST = 'VT - HISTORICO AUTOMACAO (NAO MOVER)';
  const LISTA_LOG = 'VT - LOG DE LANCAMENTOS (NAO MOVER)';
  const PREFIXO_LOG = 'VT_LOG_V1_';
  const listasLog = new Map();
  const listaTecnica = l => l.name === LISTA_HIST || l.name === LISTA_LOG;
  const ehCardLog = (c,boardId) => String(c.name||'').startsWith(PREFIXO_LOG) || String(c.name||'').startsWith('(log)') ||
    (!!listasLog.get(boardId) && c.idList === listasLog.get(boardId));
  const MANIFESTO_HIST = 'VT_INDEX_MANIFEST_V2';
  const SNAP_HIST = 'VT_SNAPSHOT_V2_';
  const EVENTO_HIST = 'VT_EVENT_V2_';
  const DELTA_HIST = 'VT_DELTA_V2_';
  const ESTADO_HIST = 'VT_SYNC_STATE_V2_';
  const JANELA_HIST = 120000;
  const DIA_HIST = 86400000;
  const cacheSync = new Map();
  const syncEmCurso = new Map();
  const memoSnapshot = new Map();
  const histKey = (boardId, tipo) => 'vt_hist_383:' + tipo + ':' + boardId;

  function statusHistorico(boardId, texto, cor = '#999') {
    if (boardId !== cfg.BOARD_ID) return;
    const el = typeof document !== 'undefined' && document.getElementById(BTN_ID + '_hist');
    if (el) { el.textContent = texto; el.style.color = cor; }
  }

  async function apiHistorico(path, params = {}, method = 'GET', body = null) {
    const c = getCreds();
    const q = new URLSearchParams({ ...params, key: c.API_KEY, token: c.API_TOKEN });
    const res = await fetch('https://api.trello.com/1/' + path + '?' + q, {
      method, cache: 'no-store', signal: AbortSignal.timeout(45000),
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const e = new Error('Histórico Trello: HTTP ' + res.status + ' (' + method + ')');
      e.status = res.status; throw e;
    }
    return res.json();
  }

  function checksumHistorico(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }
  async function compactarHistorico(texto) {
    const bytes = new Uint8Array(await new Response(new Blob([texto]).stream()
      .pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i+8192));
    return btoa(bin);
  }
  async function descompactarHistorico(base64) {
    const bin = atob(base64);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return new Response(new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream('gzip'))).text();
  }
  function expandirHistorico(l) {
    if (!Array.isArray(l) || l.length !== 5 || !/^[a-f0-9]{24}$/i.test(l[0] || '') ||
        typeof l[1] !== 'string' || typeof l[2] !== 'string' || !Array.isArray(l[3]) ||
        !l[3].every(x => typeof x === 'string') || ![0,1].includes(l[4]))
      throw new Error('Registro compacto V2 inválido.');
    return { id:l[0], name:l[1], desc:l[2], idLabels:l[3], closed:!!l[4] };
  }
  function chavesCardHistorico(c) {
    const t = (c.name || '') + ' ' + (c.desc || '');
    return new Set([...(t.match(/https?:\/\/\S+/g) || []),
      ...(t.match(/[A-Z0-9]{10,}/gi) || []), ...(t.match(/\d{10,}/g) || [])].map(chaveDedup));
  }
  function resumirHistorico(c) {
    const comprador = (c.desc || '').match(/^\s*(?:\*\*)?Comprador:(?:\*\*)?\s*([^\r\n]+)/im)?.[1]?.trim() || '';
    const ts = dataCompraCard(c), pedido = pedidoDoCard(c);
    const desc = (comprador ? '**Comprador:** ' + comprador + '\n' : '') +
      (Number.isFinite(ts)?'**Data da compra:** '+formatarCompra(ts)+'\n':'') +
      (pedido?'**Pedido:** '+pedido+'\n':'') + [...chavesCardHistorico(c)].join(' ');
    return { id:c.id, name:c.name || '', desc, idLabels:c.idLabels || [], closed:!!c.closed };
  }
  function linhaHistorico(c) { return [c.id,c.name,c.desc,c.idLabels || [],c.closed?1:0]; }
  function juntarHistorico(mapa, c) {
    // Nunca perder uma chave antiga do mesmo card quando a descrição muda.
    const anterior = mapa.get(c.id);
    if (anterior) {
      const novas = chavesCardHistorico(c);
      const faltam = [...chavesCardHistorico(anterior)].filter(k => !novas.has(k));
      if (faltam.length) c = { ...c, desc: c.desc + '\n' + faltam.join(' ') };
    }
    mapa.set(c.id,c);
    return c;
  }
  function precisaRegistrar(mapa, c) {
    const ant = mapa.get(c.id);
    if (!ant) return true;
    const chaves = chavesCardHistorico(ant);
    return [...chavesCardHistorico(c)].some(k => !chaves.has(k)) ||
      (Number.isFinite(dataCompraCard(c)) && !Number.isFinite(dataCompraCard(ant)));
  }
  function validarCardRemoto(c) {
    return c && /^[a-f0-9]{24}$/i.test(c.id || '') && typeof c.name === 'string' &&
      typeof c.desc === 'string' && typeof c.closed === 'boolean' && Array.isArray(c.idLabels) &&
      typeof c.idList === 'string';
  }

  async function listaHistorico(boardId) {
    const listas = await apiHistorico('boards/' + encodeURIComponent(boardId) + '/lists', { filter:'all',fields:'id,name,closed' });
    if (!Array.isArray(listas)) throw new Error('Não foi possível consultar as listas.');
    const logs = listas.filter(l=>l.name===LISTA_LOG&&!l.closed);
    listasLog.set(boardId,logs.length===1?logs[0].id:null);
    const achadas = listas.filter(l => l.name === LISTA_HIST);
    if (achadas.length !== 1 || achadas[0].closed || !achadas[0].id)
      throw new Error('Histórico: precisa existir uma única lista ativa "' + LISTA_HIST + '" neste quadro.');
    return achadas[0].id;
  }

  // A lista técnica também pode crescer além de uma página. Usa janelas
  // sobrepostas, evitando perder blocos criados no mesmo segundo.
  async function lerListaTecnica(idLista, completa) {
    const campos = 'id,name,closed,dateLastActivity' + (completa ? ',desc' : '');
    const todos=new Map(); let consultas=0;
    async function ler(lo,hi) {
      if(++consultas>2000) throw new Error('Limite de páginas da lista técnica.');
      const params={filter:'open',sort:'-id',limit:'500',fields:campos};
      if(lo!==null) params.since=new Date(lo-1000).toISOString();
      if(hi!==null) params.before=new Date(hi+1000).toISOString();
      const lote=await apiHistorico('lists/'+encodeURIComponent(idLista)+'/cards',params);
      if(!Array.isArray(lote)||lote.some(c=>!c||!(/^[a-f0-9]{24}$/i.test(c.id||''))||
          typeof c.name!=='string'||c.closed!==false||(completa&&typeof c.desc!=='string'))||
          new Set(lote.map(c=>c.id)).size!==lote.length) throw new Error('Leitura incompleta ou repetida da lista técnica.');
      const datas=lote.map(c=>{
        const t=parseInt(c.id.slice(0,8),16)*1000;
        if((lo!==null&&t<lo-1000)||(hi!==null&&t>hi+1000)) throw new Error('Intervalo da lista técnica ignorado.');
        if((lo===null||t>=lo)&&(hi===null||t<=hi)) todos.set(c.id,c);
        return t;
      });
      if(lote.length<500) return;
      const min=lo??Math.min(...datas),max=hi??Math.max(...datas);
      if(max-min<2000) throw new Error('Lista técnica saturada sem paginação segura.');
      const meio=Math.floor((min+max)/2000)*1000;
      if(meio<=min||meio>=max) throw new Error('Paginação técnica sem progresso.');
      await ler(lo,meio); await ler(meio,hi);
    }
    await ler(null,null);
    return [...todos.values()];
  }
  async function lerTecnicos(boardId, idLista) {
    const chave = histKey(boardId,'cache');
    let cache;
    try { cache = GM_getValue(chave, null); } catch {}
    let cards;
    if (!cache || cache.idLista !== idLista || !Array.isArray(cache.cards)) {
      cards = await lerListaTecnica(idLista,true);
    } else {
      const anterior = new Map(cache.cards.map(c => [c.id,c]));
      const meta = await lerListaTecnica(idLista,false);
      const idsAtuais=new Set(meta.map(c=>c.id));
      if(cache.cards.some(c=>c.name.startsWith(DELTA_HIST)&&!idsAtuais.has(c.id)))
        throw new Error('Um bloco de histórico V2 desapareceu da lista técnica. Restaure-o antes de lançar.');
      const faltam = meta.filter(c => {
        const a = anterior.get(c.id);
        return !a || !c.dateLastActivity || a.dateLastActivity !== c.dateLastActivity || a.name !== c.name ||
          typeof a.desc !== 'string' || c.name === MANIFESTO_HIST || c.name.startsWith(ESTADO_HIST);
      });
      if (faltam.length > 8) cards = await lerListaTecnica(idLista,true);
      else {
        let i=0;
        await Promise.all(Array.from({length:Math.min(4,faltam.length)},async () => {
          while (i<faltam.length) {
            const m=faltam[i++];
            const c=await apiHistorico('cards/'+encodeURIComponent(m.id), {fields:'id,name,closed,dateLastActivity,desc,idList'});
            if (c.id !== m.id || c.closed !== false || c.idList !== idLista || c.name !== m.name || typeof c.desc !== 'string')
              throw new Error('Bloco técnico mudou durante a leitura. Tente novamente.');
            anterior.set(c.id,c);
          }
        }));
        cards = meta.map(m => anterior.get(m.id));
      }
    }
    // O cache é apenas aceleração. Sempre validamos manifesto, sequência e hashes.
    try { GM_setValue(chave,{idLista,cards}); } catch { /* sem cache, próxima leitura baixa novamente */ }
    return cards;
  }
  function parseJSONHist(txt, mensagem) {
    try { return JSON.parse(txt); } catch { throw new Error(mensagem); }
  }

  async function carregarHistorico(boardId, tecnicos) {
    const mm=tecnicos.filter(c=>c.name===MANIFESTO_HIST);
    if (mm.length!==1) throw new Error('Manifesto V2 ausente ou duplicado; nenhum lançamento autorizado.');
    const m=parseJSONHist(mm[0].desc,'Manifesto V2 inválido.');
    if (m?.v!==2 || typeof m.gen!=='string' || !Number.isInteger(m.count) || m.count<1 ||
        !Number.isInteger(m.chunks) || m.chunks<1 || !Number.isInteger(m.size) || m.size<1 ||
        typeof m.digest!=='string') throw new Error('Manifesto V2 incompleto.');
    const partes=tecnicos.filter(c=>c.name.startsWith(SNAP_HIST+m.gen+'_')).sort((a,b)=>a.name.localeCompare(b.name));
    if (partes.length!==m.chunks || partes.some((p,i)=>p.name!==SNAP_HIST+m.gen+'_'+String(i).padStart(6,'0')))
      throw new Error('Snapshot V2 incompleto ou fora de sequência.');
    const base64=partes.map(c=>c.desc).join('');
    if (base64.length!==m.size || checksumHistorico(base64)!==m.digest)
      throw new Error('Integridade do snapshot V2 não confere.');
    const mk=m.gen+':'+m.digest+':'+m.size+':'+m.count;
    let snapshot=memoSnapshot.get(boardId);
    if (!snapshot || snapshot.key!==mk) {
      const linhas=parseJSONHist(await descompactarHistorico(base64),'Snapshot V2 descompactado inválido.');
      if (!Array.isArray(linhas) || linhas.length!==m.count) throw new Error('Quantidade de registros V2 não confere.');
      const cards=new Map();
      for (const l of linhas) { const c=expandirHistorico(l); if(cards.has(c.id)) throw new Error('ID duplicado no snapshot.'); cards.set(c.id,c); }
      snapshot={key:mk,cards}; memoSnapshot.set(boardId,snapshot);
    }
    const mapa=new Map(snapshot.cards);
    const eventos=tecnicos.filter(c=>c.name.startsWith(EVENTO_HIST) || c.name.startsWith(DELTA_HIST)).sort((a,b)=>a.id.localeCompare(b.id));
    for (const item of eventos) {
      const d=parseJSONHist(item.desc,'Evento/delta V2 inválido: '+item.name);
      if(d?.v!==2) throw new Error('Evento/delta com versão inválida.');
      if(item.name.startsWith(EVENTO_HIST)) juntarHistorico(mapa,expandirHistorico(d.card));
      else for(const c of await lerDeltaHistorico(item.desc)) juntarHistorico(mapa,c);
    }
    const agora=Date.now();
    const dataBase=Number(m.updatedAt) || parseInt(m.gen,36);
    if(!Number.isFinite(dataBase)||dataBase<Date.UTC(2012,0,1)||dataBase>agora+JANELA_HIST)
      throw new Error('Data do manifesto V2 inválida.');
    // Sobreposição de sete dias na implantação para recuperar vendas durante a
    // importação antiga. Os checkpoints só avançam depois de concluir a consulta.
    const inicial=Math.floor((dataBase-7*DIA_HIST)/1000)*1000;
    let through=inicial, estado=null;
    const idsDeltas=new Set(tecnicos.filter(c=>c.name.startsWith(DELTA_HIST)).map(c=>c.id));
    for (const c of tecnicos.filter(c=>c.name===ESTADO_HIST+m.gen)) {
      const d=parseJSONHist(c.desc,'Checkpoint V2 inválido.');
      if(d?.v!==2||d.kind!=='checkpoint'||d.gen!==m.gen||!Number.isInteger(d.through)||
         d.through<inicial||d.through>agora+JANELA_HIST) throw new Error('Checkpoint V2 inconsistente.');
      if(d.deltaCount!==undefined && (!Number.isInteger(d.deltaCount)||d.deltaCount<0||d.deltaCount>idsDeltas.size))
        throw new Error('Checkpoint indica blocos ausentes. Restaure o histórico antes de lançar.');
      if(!estado||d.through>through){through=d.through;estado=c;}
    }
    return { mapa, gen:m.gen, through, estado, inicial, idsDeltas };
  }

  // Intervalos de CRIAÇÃO do card (ativos e arquivados). Bissecção em janelas
  // saturadas de 1000; sobreposição nas fronteiras para IDs do mesmo segundo.
  async function consultarIntervalo(boardId, de, ate, idLista) {
    const out=new Map(); let chamadas=0; let rota='query';
    async function ler(lo,hi) {
      if(++chamadas>2000) throw new Error('Limite de consultas do histórico; sincronização não concluída.');
      if(chamadas%10===0) statusHistorico(boardId,'⏳ Histórico: '+out.size+' cards lidos…','#e0af52');
      const q={fields:'id,name,desc,idLabels,closed,idList',limit:'1000',
        since:new Date(lo-1000).toISOString(),before:new Date(hi+1000).toISOString()};
      const base='boards/'+encodeURIComponent(boardId)+'/cards';
      await pausaTrello(180);
      let cards;
      try { cards=await apiHistorico(base+(rota==='path'?'/all':''),rota==='query'?{...q,filter:'all'}:q); }
      catch(e) {
        if(rota!=='query'||![400,404,405].includes(e.status)) throw e;
        rota='path'; cards=await apiHistorico(base+'/all',q);
      }
      if(!Array.isArray(cards)||cards.some(c=>!validarCardRemoto(c))) throw new Error('Retorno incompleto ao sincronizar vendas.');
      for(const c of cards) {
        const t=parseInt(c.id.slice(0,8),16)*1000;
        if(t<lo-1000||t>hi+1000) throw new Error('Trello não respeitou o intervalo de sincronização.');
        if(t>=lo&&t<=hi&&c.idList!==idLista&&!ehCardLog(c,boardId)) out.set(c.id,c);
      }
      if(cards.length<1000) return;
      if(hi-lo<2000 || new Set(cards.map(c=>c.id)).size!==cards.length)
        throw new Error('Intervalo saturado sem paginação segura.');
      const mid=Math.floor((lo+hi)/2000)*1000;
      if(mid<=lo||mid>=hi) throw new Error('Paginação sem progresso.');
      await ler(lo,mid); await ler(mid,hi);
    }
    if(de<=ate) await ler(de,ate);
    return out;
  }

  function lerFilaHistorico(boardId) {
    const fila=GM_getValue(histKey(boardId,'fila'),[]);
    if(!Array.isArray(fila)) throw new Error('Fila local do histórico inválida.');
    const mapa=new Map();
    for(const l of fila){const c=expandirHistorico(l);mapa.set(c.id,c);}
    return mapa;
  }
  function enfileirarHistorico(boardId, c) {
    const fila=lerFilaHistorico(boardId);
    juntarHistorico(fila,resumirHistorico(c));
    GM_setValue(histKey(boardId,'fila'),[...fila.values()].map(linhaHistorico));
  }
  function retirarFilaHistorico(boardId, mapa) {
    const fila=lerFilaHistorico(boardId);
    let mudou=false;
    for(const [id,c] of fila) if(!precisaRegistrar(mapa,c)){fila.delete(id);mudou=true;}
    if(mudou) GM_setValue(histKey(boardId,'fila'),[...fila.values()].map(linhaHistorico));
  }
  async function payloadDelta(lista) {
    const data=await compactarHistorico(JSON.stringify(lista.map(linhaHistorico)));
    return JSON.stringify({v:2,kind:'batch',count:lista.length,digest:checksumHistorico(data),data});
  }
  async function lerDeltaHistorico(desc) {
    const d=parseJSONHist(desc,'Bloco de histórico inválido.');
    if(d?.v!==2||d.kind!=='batch'||typeof d.data!=='string'||checksumHistorico(d.data)!==d.digest||
      !Number.isInteger(d.count)||d.count<1) throw new Error('Integridade do delta V2 não confere.');
    const linhas=parseJSONHist(await descompactarHistorico(d.data),'Delta V2 descompactado inválido.');
    if(!Array.isArray(linhas)||linhas.length!==d.count) throw new Error('Contagem do delta V2 não confere.');
    return linhas.map(expandirHistorico);
  }
  async function blocosHistorico(cards) {
    const blocos=[];
    async function bloco(lista){
      const desc=await payloadDelta(lista);
      if(desc.length<=11000){blocos.push({desc,cards:lista});return;}
      if(lista.length===1) throw new Error('Um registro do histórico excedeu o limite de bloco.');
      const m=Math.floor(lista.length/2); await bloco(lista.slice(0,m));await bloco(lista.slice(m));
    }
    for(let i=0;i<cards.length;i+=250) await bloco(cards.slice(i,i+250));
    return blocos;
  }
  // Cada instalação é dona apenas da sua cauda V2. Nunca altera snapshot,
  // manifesto, eventos legados nem deltas de outra instalação.
  function escritorHistorico(){
    const chave='vt_hist_383:escritor';
    let id=GM_getValue(chave,'');
    if(!id){id=crypto.randomUUID().replace(/-/g,''); GM_setValue(chave,id);}
    return id;
  }
  async function completarCauda(boardId,idLista,repo,novos,escritor) {
    const chave=histKey(boardId,'cauda');
    const ptr=GM_getValue(chave,null);
    if(!ptr||!ptr.id||!ptr.name?.startsWith(DELTA_HIST+escritor+'_')||ptr.idLista!==idLista) return;
    const c=await apiHistorico('cards/'+encodeURIComponent(ptr.id),{fields:'id,name,desc,closed,idList'});
    if(c.id!==ptr.id||c.name!==ptr.name||c.closed!==false||c.idList!==idLista)
      throw new Error('Bloco de histórico da instalação não está disponível.');
    const antigas=await lerDeltaHistorico(c.desc);
    const mapa=new Map(antigas.map(x=>[x.id,x]));
    antigas.forEach(x=>juntarHistorico(repo.mapa,x));
    // Se o bloco já tem a venda (confirmação perdida), não a publique de novo.
    for(let i=novos.length-1;i>=0;i--) if(!precisaRegistrar(repo.mapa,novos[i])) novos.splice(i,1);
    if(!novos.length||mapa.size>=250) return;
    let lo=0,hi=Math.min(novos.length,250-mapa.size),melhor=null;
    while(lo<hi){
      const n=Math.ceil((lo+hi)/2);
      const m=new Map(mapa);
      for(const x of novos.slice(0,n)) juntarHistorico(m,x);
      const desc=await payloadDelta([...m.values()]);
      if(desc.length<=11000){lo=n;melhor=desc;}else hi=n-1;
    }
    if(!lo) return;
    if(!melhor) {
      for(const x of novos.slice(0,lo)) juntarHistorico(mapa,x);
      melhor=await payloadDelta([...mapa.values()]);
    }
    if(cfg.BOARD_ID!==boardId) throw new Error('Quadro mudou durante sincronização.');
    const r=await apiHistorico('cards/'+encodeURIComponent(c.id),{},'PUT',{desc:melhor});
    if(r?.id!==c.id) throw new Error('Trello não confirmou a atualização do bloco.');
    for(const x of novos.splice(0,lo)) juntarHistorico(repo.mapa,x);
  }
  async function publicarDeltas(boardId,idLista,repo,candidatos) {
    if(cfg.BOARD_ID!==boardId) throw new Error('Quadro mudou durante sincronização.');
    const novos=[];
    for(const c of candidatos.values()) if(precisaRegistrar(repo.mapa,c)) {
      const ant=repo.mapa.get(c.id);
      const tmp=new Map(ant?[[ant.id,ant]]:[]);
      novos.push(juntarHistorico(tmp,c));
    }
    const total=novos.length;
    if(novos.length){
      const escritor=escritorHistorico();
      await completarCauda(boardId,idLista,repo,novos,escritor);
      for(const b of await blocosHistorico(novos)){
        if(cfg.BOARD_ID!==boardId) throw new Error('Quadro mudou durante sincronização.');
        const nome=DELTA_HIST+escritor+'_'+crypto.randomUUID().replace(/-/g,'');
        // POST técnico sem retry cego. Se a confirmação se perder, a próxima
        // sincronização relê os blocos e não recria cards de produção.
        const res=await apiHistorico('cards',{},'POST',{idList:idLista,name:nome,desc:b.desc});
        if(!res?.id) throw new Error('Trello não confirmou o bloco do histórico.');
        b.cards.forEach(c=>juntarHistorico(repo.mapa,c));
        repo.idsDeltas.add(res.id);
        GM_setValue(histKey(boardId,'cauda'),{id:res.id,name:nome,idLista});
        await pausaTrello(180);
      }
    }
    retirarFilaHistorico(boardId,repo.mapa);
    return total;
  }
  async function salvarCheckpoint(boardId,idLista,repo,through){
    if(repo.estado && through-repo.through<300000) return;
    if(cfg.BOARD_ID!==boardId) throw new Error('Quadro mudou durante sincronização.');
    const desc=JSON.stringify({v:2,kind:'checkpoint',gen:repo.gen,through,deltaCount:repo.idsDeltas.size});
    const r=repo.estado
      ? await apiHistorico('cards/'+encodeURIComponent(repo.estado.id),{},'PUT',{desc})
      : await apiHistorico('cards',{},'POST',{idList:idLista,name:ESTADO_HIST+repo.gen,desc});
    if(!r?.id) throw new Error('Trello não confirmou o checkpoint.');
    repo.estado={id:r.id};repo.through=through;
  }
  async function comTravaHistorico(boardId,fn){
    if(!navigator.locks?.request) throw new Error('Web Locks indisponível para sincronizar histórico.');
    return navigator.locks.request('flag-brasil-historico-'+boardId,{mode:'exclusive'},fn);
  }
  async function sincronizarHistorico(boardId=cfg.BOARD_ID,forcar=false) {
    if(!boardId||boardId!==cfg.BOARD_ID) throw new Error('Quadro alterado; reabra o lançador.');
    if(syncEmCurso.has(boardId)) return syncEmCurso.get(boardId);
    const cache=cacheSync.get(boardId);
    if(!forcar&&cache&&Date.now()-cache.at<15000) return cache;
    const tarefa=comTravaHistorico(boardId,async()=>{
      statusHistorico(boardId,'⏳ Sincronizando histórico…','#e0af52');
      const idLista=await listaHistorico(boardId);
      const tecnicos=await lerTecnicos(boardId,idLista);
      const repo=await carregarHistorico(boardId,tecnicos);
      const ate=Math.floor((Date.now()-2000)/1000)*1000;
      const de=Math.max(repo.inicial,repo.through-JANELA_HIST);
      // A amostra atual mantém etiquetas, comprador e estados recentes; o
      // intervalo completo cobre o hiato desde o snapshot, sem limite de 1000.
      const [intervalo,amostra]=await Promise.all([consultarIntervalo(boardId,de,ate,idLista),getAmostraAtual(boardId)]);
      const atuais=new Map(intervalo);
      for(const c of amostra.cards) if(c.idList!==idLista&&!ehCardLog(c,boardId)) atuais.set(c.id,c);
      const candidatos=lerFilaHistorico(boardId);
      for(const c of atuais.values()) juntarHistorico(candidatos,resumirHistorico(c));
      const n=await publicarDeltas(boardId,idLista,repo,candidatos);
      if(ate>=repo.through) await salvarCheckpoint(boardId,idLista,repo,ate);
      const mapa=new Map(repo.mapa);
      for(const c of atuais.values()) juntarHistorico(mapa,c);
      const result={at:Date.now(),idLista,repo,mapa,boardId};
      cacheSync.set(boardId,result);
      statusHistorico(boardId,'✓ Histórico '+new Date(result.at).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}),'#34d399');
      console.log('[VT] Histórico compartilhado:',mapa.size,'cards conhecidos;',n,'registros novos.');
      return result;
    }).catch(e=>{
      cacheSync.delete(boardId);
      statusHistorico(boardId,'⚠ Histórico não sincronizado','#f87171');throw e;
    }).finally(()=>syncEmCurso.delete(boardId));
    syncEmCurso.set(boardId,tarefa);
    return tarefa;
  }
  async function publicarFilaAposLote(dados){
    if(!lerFilaHistorico(dados.boardId).size) return;
    await comTravaHistorico(dados.boardId,async()=>{
      const s=cacheSync.get(dados.boardId);
      if(!s||s.idLista!==dados.idLista) throw new Error('Histórico indisponível; registros locais aguardam sincronização.');
      const fila=lerFilaHistorico(dados.boardId);
      await publicarDeltas(dados.boardId,s.idLista,s.repo,fila);
      for(const c of fila.values()) juntarHistorico(s.mapa,c);
    });
  }

  function iniciarSincronizacaoFundo(forcar=false) {
    const c=getCreds();
    if(credsFaltando(c)||c.BOARD_ID_ML===c.BOARD_ID_SHOPEE) return;
    sincronizarHistorico(cfg.BOARD_ID,forcar).catch(e=>console.warn('[VT] Sincronização:',e.message));
  }

  // Histórico compacto, persistente por quadro/origem. Só IDs de pedidos e
  // cartões efetivamente encontrados/lançados; sem nomes, endereços ou descrições.
  const MAX_HISTORICO_DEDUP = 5000;
  const chaveHistorico = boardId => 'vt_historico_dedup_382:' + boardId;
  function lerHistorico(boardId) {
    try {
      const linhas = JSON.parse(localStorage.getItem(chaveHistorico(boardId)) || '[]');
      if (!Array.isArray(linhas)) return new Map();
      return new Map(linhas.filter(l => Array.isArray(l) && typeof l[0] === 'string' && typeof l[1] === 'string')
        .slice(-MAX_HISTORICO_DEDUP));
    } catch { return new Map(); }
  }
  function aplicarHistorico(dados) {
    for (const [k, id] of lerHistorico(dados.boardId)) {
      if (dados.existentes.has(k)) {
        // Se outra aba acrescentou um ID após o preview, a readição antiga
        // não deve autorizá-lo sem uma nova seleção.
        dados.idsPorChave.get(k)?.add(id);
        continue;
      }
      dados.existentes.add(k);
      dados.historicoLocal.add(k);
      dados.origem.set(k, 'histórico local');
      dados.idsPorChave.set(k, new Set([id]));
    }
  }
  function lembrarPedidos(dados, pedidos, idCriado = '') {
    try {
      const h = lerHistorico(dados.boardId);
      let mudou = false;
      for (const p of pedidos) {
        const chave = encontrarChave(p, dados);
        if (!idCriado && (!chave || dados.historicoLocal.has(chave))) continue;
        const ids = [...idsPedido(p, dados)];
        const id = idCriado || ids[0];
        if (!id) continue;
        for (const k of chavesPedido(p)) {
          if (!idCriado && h.has(k) && !ids.includes(h.get(k))) continue;
          h.delete(k); h.set(k, id); mudou = true;
        }
      }
      if (mudou) localStorage.setItem(chaveHistorico(dados.boardId),
        JSON.stringify([...h].slice(-MAX_HISTORICO_DEDUP)));
    } catch (e) { console.warn('[VT] Histórico local indisponível:', e.message); }
  }
  function estadoDedup(dados, k) {
    return dados.arquivados.has(k) ? 'arquivado' :
      dados.historicoLocal.has(k) ? 'histórico local' : 'ativo';
  }

  function indexarCards(dados, cards, incluirClientes = false) {
    const { existentes, cardsPorCliente, origem, arquivados, idsPorChave } = dados;
    cards.forEach(c => {
      if(ehCardLog(c,dados.boardId))return;
      const txt = (c.name || '') + ' ' + (c.desc || '');
      const guarda = raw => {
        const k = chaveDedup(raw);
        existentes.add(k);
        if (!origem.has(k) || c.closed || dados.historicoLocal.has(k)) origem.set(k, c.name || '');
        if (dados.historicoLocal.delete(k)) idsPorChave.delete(k);
        if (c.closed) arquivados.add(k);
        if (!idsPorChave.has(k)) idsPorChave.set(k, new Set());
        idsPorChave.get(k).add(c.id);
      };
      (txt.match(/https?:\/\/\S+/g) || []).forEach(guarda);
      (txt.match(/[A-Z0-9]{10,}/gi) || []).forEach(guarda);
      (txt.match(/\d{10,}/g) || []).forEach(guarda);
      if (!incluirClientes) return;
      const comprador = (c.desc || '').match(/^\s*(?:\*\*)?Comprador:(?:\*\*)?\s*([^\r\n]+)/im)?.[1]?.trim() || '';
      const nome = nomeCliente(comprador || c.name);
      if (nome.length >= MIN_NOME) {
        if (!cardsPorCliente.has(nome)) cardsPorCliente.set(nome, []);
        cardsPorCliente.get(nome).push({ id: c.id, idLabels: c.idLabels || [], closed:!!c.closed, compraEm:dataCompraCard(c), pedido:pedidoDoCard(c) });
      }
    });
  }

  async function getDadosExistentes(boardId = cfg.BOARD_ID, forcar = false) {
    const s = await sincronizarHistorico(boardId,forcar);
    const dados = { existentes: new Set(), cardsPorCliente: new Map(), origem: new Map(),
      arquivados: new Set(), idsPorChave: new Map(), criados: new Set(), historicoLocal: new Set(),
      consultadoEm: s.at, limitado:false, boardId, idLista:s.idLista };
    indexarCards(dados,[...s.mapa.values()],true);
    aplicarHistorico(dados);
    return dados;
  }

  // Trava real entre abas do mesmo navegador/origem, cobrindo leitura + POST.
  // Sem Web Locks, não executar sem proteção. Máquinas/perfis distintos não
  // compartilham essa trava; histórico compartilhado reduz, mas não elimina, a corrida.
  async function comTravaQuadro(fn) {
    if (!navigator.locks?.request) throw new Error('Web Locks indisponível; use Chrome/Edge atualizado para lançar com segurança.');
    const boardId = cfg.BOARD_ID;
    const nome = 'flag-brasil-vendas-trello-' + boardId;
    return navigator.locks.request(nome, { mode: 'exclusive', ifAvailable: true }, lock => {
      if (!lock) throw new Error('Outra aba está lançando neste quadro. Aguarde e tente novamente.');
      return fn(boardId);
    });
  }

  function chavePendente(dados, p) {
    return 'vt_post_pendente:' + dados.boardId + ':' + chaveDedup(p._chave);
  }

  // Confere somente o índice da execução (sem GET por pedido).
  // Preserva a proteção de POST incerto e readição explicitamente confirmada.
  async function verificarAntesDoPost(p, dados) {
    if (!dados || !dados.idLista || dados.boardId !== cfg.BOARD_ID || !chavesPedido(p).length)
      throw new Error('Proteção anti-duplicados sem quadro ou ID válido.');
    if (chavesPedido(p).some(k => dados.criados.has(k))) return 'já criado nesta execução';
    const achou = encontrarChave(p, dados);
    const pendente = chavePendente(dados, p);
    const registroPendente = localStorage.getItem(pendente);
    if (registroPendente) {
      // Um POST anterior pode ter sido aceito mesmo sem resposta. Nunca
      // readicionar automaticamente nesse estado; se encontrado, encerra a dúvida.
      let idsAnteriores;
      try { idsAnteriores = JSON.parse(registroPendente).ids; } catch { /* legado/inválido */ }
      if (Array.isArray(idsAnteriores) && [...idsPedido(p, dados)].some(id => !idsAnteriores.includes(id))) {
        localStorage.removeItem(pendente);
        return 'POST anterior já localizado';
      }
      throw new Error('POST anterior sem confirmação para ' + p._chave +
        '. Confira o Trello antes de liberar manualmente a chave ' + pendente + ' no armazenamento local.');
    }
    if (achou) {
      const ids = idsPedido(p, dados);
      const autorizados = new Set(p._idsExistentes || []);
      if (!p._jaExiste || [...ids].some(id => !autorizados.has(id)) ||
          !confirm(`READIÇÃO MANUAL — pedido ${p._chave}\nJá existe card ${estadoDedup(dados, achou).toUpperCase()}: ${dados.origem.get(achou)}.\nDeseja realmente criar OUTRO card para esta venda?`))
        return 'já consta: ' + estadoDedup(dados, achou);
    }
    return null;
  }

  // v3.3: mostra no console (F12) quais vendas foram puladas e por qual card —
  // dá pra conferir se os cards MANUAL estão sendo reconhecidos.
  function logJaExistentes(pedidos, dados) {
    const puladas = pedidos.filter(p => encontrarChave(p, dados));
    if (!puladas.length) return;
    console.log(`[VT] ${puladas.length} venda(s) já no Trello (puladas):`);
    console.table(puladas.map(p => ({
      venda: p._chave,
      nick: p.comprador || p.nome,
      'achada no card': dados.origem.get(encontrarChave(p, dados)) || '(?)',
      estado: estadoDedup(dados, encontrarChave(p, dados)),
    })));
  }

  async function getListas() {
    const { API_KEY, API_TOKEN } = getCreds();
    const res = await fetch(
      `https://api.trello.com/1/boards/${cfg.BOARD_ID}/lists?key=${API_KEY}&token=${API_TOKEN}`
    );
    if (!res.ok) throw new Error(`listas: HTTP ${res.status} (confira Board ID / chave / token)`);
    const todas = await res.json();
    return todas.filter(l=>!listaTecnica(l) && cfg.FILTRO_LISTAS(l));
  }

  // Log por card de produção, com fila durável e reconciliação após erro.
  const chaveFilaLog=boardId=>'vt_log_384:'+boardId;
  function filaLog(boardId){
    const q=GM_getValue(chaveFilaLog(boardId),[]);
    if(!Array.isArray(q))throw Error('Fila de log inválida.');
    return q;
  }
  function salvarFilaLog(boardId,q){GM_setValue(chaveFilaLog(boardId),q);}
  function logDescricao(p,desc){
    const pedido=idCompra(p);
    const data=formatarCompra(p.compraEm);
    if(!pedido||!data)throw Error('Data/hora real da compra ou ID indisponível ('+(pedido||'?')+'). Nenhum card foi criado.');
    const itens=p.itens||[];
    if(!itens.length)throw Error('Produtos não encontrados no pedido '+pedido);
    return ['**Cliente:** '+String(p.nome||p.comprador||'Não identificado').replace(/[\r\n]+/g,' ').trim(),'**Data da compra:** '+data,'**ID da compra (log):** '+pedido,'','**Produtos:**',
      ...itens.map(i=>'- '+i.titulo+' | SKU: '+(i.sku||'NÃO INFORMADO')+(i.variacao?' | Variação: '+i.variacao:'')+' | '+i.qtd),
      '', '**TOTAL:** '+p.totalQtd, ...(/CONFERIR ITENS SHOPEE/.test(desc||'')?['⚠️ Itens oriundos da página; API não validou.']:[])].join('\n');
  }
  function gravarIntencaoLog(p,dados,desc){
    const q=filaLog(dados.boardId);
    const intent={token:crypto.randomUUID(),cardId:null,desc:logDescricao(p,desc),pedido:idCompra(p),
      chaves:chavesPedido(p),antes:[...idsPedido(p,dados)]};
    q.push(intent);salvarFilaLog(dados.boardId,q);return intent;
  }
  function atualizarIntencaoLog(boardId,intent,cardId){
    const q=filaLog(boardId),i=q.findIndex(x=>x.token===intent.token);
    if(i<0)throw Error('Intenção do log ausente.');
    q[i].cardId=cardId;intent.cardId=cardId;salvarFilaLog(boardId,q);
  }
  function retirarIntencaoLog(boardId,intent){
    salvarFilaLog(boardId,filaLog(boardId).filter(x=>x.token!==intent.token));
  }
  async function publicarLog(dados,intent,recuperacao=false){
    if(dados.boardId!==cfg.BOARD_ID||!dados.idLog)throw Error('Lista de log não validada.');
    if(!intent.cardId)throw Error('Card de produção não confirmado: '+intent.pedido);
    const identificador=PREFIXO_LOG+intent.cardId;
    const cliente=String(intent.desc||'').match(/^\*\*Cliente:\*\* (.+)$/m)?.[1]?.trim()||'Cliente';
    const dataLancamento=formatarCompra(parseInt(intent.cardId.slice(0,8),16)*1000);
    const name='(log)'+Array.from(cliente).slice(0,5).join('')+'** | '+dataLancamento.split(' - ')[0];
    const desc=intent.desc+'\n**Data do lançamento:** '+dataLancamento+'\n**Referência técnica:** '+identificador;
    const mesmoLog=c=>c.name===identificador||String(c.desc||'').split(/\r?\n/).includes('**Referência técnica:** '+identificador);
    if(recuperacao){
      const logs=await lerListaTecnica(dados.idLog,true);
      if(logs.some(mesmoLog)){retirarIntencaoLog(dados.boardId,intent);return;}
      // Um log arquivado também conta; não fazer um POST cego se não podemos
      // confirmar todos os arquivados recentes (as listas de log não se movem).
      const antigos=await apiHistorico('lists/'+encodeURIComponent(dados.idLog)+'/cards',{filter:'closed',fields:'id,name,desc',limit:'1000'});
      if(!Array.isArray(antigos)||antigos.length>=1000)throw Error('Não foi possível verificar logs arquivados.');
      if(antigos.some(mesmoLog)){retirarIntencaoLog(dados.boardId,intent);return;}
    }
    const res=await apiHistorico('cards',{},'POST',{idList:dados.idLog,name,desc});
    if(!res?.id)throw Error('Trello não confirmou o log de '+intent.pedido);
    retirarIntencaoLog(dados.boardId,intent);
  }
  async function prepararLog(dados){
    // listaHistorico já leu as listas e validou a identidade do quadro.
    dados.idLog=listasLog.get(dados.boardId);
    if(!dados.idLog||dados.idLog===dados.idLista)throw Error('Crie uma única lista ativa "'+LISTA_LOG+'" neste quadro.');
    const q=filaLog(dados.boardId);
    for(const intent of q){
      if(!intent.cardId){
        const ids=new Set(intent.chaves.flatMap(k=>[...(dados.idsPorChave.get(k)||[])]));
        const novos=[...ids].filter(id=>!intent.antes.includes(id));
        if(novos.length!==1)throw Error('Lançamento sem confirmação para '+intent.pedido+'. Confira o Trello antes de liberar o log pendente.');
        atualizarIntencaoLog(dados.boardId,intent,novos[0]);
      }
      await publicarLog(dados,intent,true);
      const pend='vt_post_pendente:'+dados.boardId+':'+intent.chaves[0];
      if(localStorage.getItem(pend))localStorage.removeItem(pend);
    }
  }

  async function criarCard(p, listId, dados) {
    if(listId===dados?.idLista||listId===dados?.idLog) throw new Error('Lista técnica não é destino de vendas.');
    const motivo = await verificarAntesDoPost(p, dados);
    if (motivo) {
      console.log('[VT] Anti-duplicados:', p._chave, motivo);
      return { ignorado: true, motivo };
    }
    // Também protege a readição manual de cards antigos e tenta novamente em caso de falha no preview.
    if (PLATAFORMA === 'ml' && !p.nomeExibicao) await mlResolverNome(p);
    let desc=PLATAFORMA==='shopee'?await spDescricaoComNome(p):await mlDescricaoComDestinatario(p);
    if(PLATAFORMA==='ml')p.compraEm=dataCompraTexto(p.data);
    const dt=formatarCompra(p.compraEm);
    if(dt&&!/^\*\*Data da compra:\*\*/m.test(desc)){
      const linha=/^\*\*(?:Pedido|ID do Pedido):\*\*[^\r\n]*/m;
      desc=linha.test(desc)?desc.replace(linha,m=>m+'\n**Data da compra:** '+dt):desc+'\n**Data da compra:** '+dt;
    }
    if(!p._jaExiste)Object.assign(p,marcarMaisCompras([p],dados.cardsPorCliente)[0]);
    else {p.maisCompras=false;p._anteriores=[];}
    const creds = getCreds();
    const labels = [];

    // ── v1.3: etiquetas por plataforma (v2.7: resolvidas pelo nome no quadro) ──
    const etq = await resolverEtiquetas();
    if (p.isReclamacao && etq.reclam) labels.push(etq.reclam);
    // Mais compras costuma ser revenda/franquia — vai junto com "sem logo",
    // mesmo par que o botão 🔎 Rastrear do painel de chat aplica.
    if (PLATAFORMA==='shopee' && p.maisCompras && etq.mais)    labels.push(etq.mais);
    if (PLATAFORMA==='shopee' && p.maisCompras && etq.semLogo) labels.push(etq.semLogo);

    const body = { name: p.nome, desc, idList: listId };
    if (p.dueDate)     body.due      = p.dueDate;
    if (labels.length) body.idLabels = labels;

    const pendente = chavePendente(dados, p);
    if (dados.boardId !== cfg.BOARD_ID) throw new Error('Quadro mudou durante a execução.');
    if(!p._jaExiste&&!dados.idLog)throw Error('Lista de log não validada.');
    const intent=p._jaExiste?null:gravarIntencaoLog(p,dados,desc);
    localStorage.setItem(pendente, JSON.stringify({ momento: Date.now(), ids: [...idsPedido(p, dados)] }));
    const res = await fetch(
      `https://api.trello.com/1/cards?key=${creds.API_KEY}&token=${creds.API_TOKEN}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) }
    );
    if (!res.ok) {
      // 4xx explícito (exceto timeout) é uma rejeição; não repetir automaticamente.
      if (res.status >= 400 && res.status < 500 && res.status !== 408) { localStorage.removeItem(pendente); if(intent)retirarIntencaoLog(dados.boardId,intent); }
      throw new Error('Criação Trello: HTTP ' + res.status);
    }
    const card = await res.json();
    if (!card?.id) throw new Error('POST sem ID confirmado; lançamento pendente de revisão.');
    chavesPedido(p).forEach(k => dados.criados.add(k));
    const cardConfirmado={...body,...card,closed:false,idLabels:card.idLabels || labels};
    if(intent)atualizarIntencaoLog(dados.boardId,intent,card.id);
    indexarCards(dados, [cardConfirmado],true);
    enfileirarHistorico(dados.boardId,cardConfirmado);
    lembrarPedidos(dados, [p], card.id);
    localStorage.removeItem(pendente);
    if(intent) { try{await publicarLog(dados,intent);}catch(e){card.erroLog=e.message; } }
    return card;
  }

  // Aplica as etiquetas que faltam nos cards ANTIGOS do mesmo cliente.
  // Antes só o pedido novo era marcado, então o quadro ficava com um card do
  // par etiquetado e o outro não. Devolve quantos cards foram atualizados.
  async function etiquetarAnteriores(novos) {
    if(PLATAFORMA!=='shopee')return 0;
    const { API_KEY, API_TOKEN } = getCreds();
    const etq = await resolverEtiquetas();
    const alvos = alvosRetroativos(novos, etq.mais, etq.semLogo);

    let atualizados = 0;
    for (const [cardId, labels] of alvos) {
      let algum = false;
      for (const labelId of labels) {
        try {
          const res = await fetch(
            `https://api.trello.com/1/cards/${cardId}/idLabels?value=${labelId}&key=${API_KEY}&token=${API_TOKEN}`,
            { method: 'POST' }
          );
          if (res.ok) algum = true;
        } catch { /* etiqueta é acessório: não derruba a criação dos cards */ }
        await new Promise(r => setTimeout(r, 120));
      }
      if (algum) atualizados++;
    }
    return atualizados;
  }

  // ─── Kits ─────────────────────────────────────────────────────
  // Anúncios tipo "Kit Completo 2 UNIDADES" vendem x1 mas contêm N unidades.
  // Detecta N no título ou SKU (ex: "2 UNIDADES", "2 UN", SKU "…-2UNI", "KIT COM 2")
  // para o TOTAL refletir unidades reais (qtd comprada × unidades por kit).
  function unidadesPorKit(titulo, sku) {
    const t = ' ' + ((titulo || '') + ' ' + (sku || '')).toUpperCase() + ' ';
    let m = t.match(/(\d+)\s*(?:UNIDADES?|UNID|UNI|UN|PE[ÇC]AS?)\b/);
    if (!m) m = t.match(/KIT\s*(?:COM|C\/)\s*(\d+)\b/);
    return m ? Math.max(1, parseInt(m[1])) : 1;
  }

  // ─── ML: scrape ───────────────────────────────────────────────
  const MESES = { janeiro:1,fevereiro:2,março:3,abril:4,maio:5,junho:6,julho:7,agosto:8,setembro:9,outubro:10,novembro:11,dezembro:12 };
  const BOTOES_ML = ['já estou com o produto', 'já tenho os produtos'];

  function mlDueDate(card) {
    const textos = [...card.querySelectorAll('*')]
      .filter(e => e.children.length === 0 && e.innerText).map(e => e.innerText.trim());
    for (const t of textos) {
      const m = t.match(/até o dia\s+(\d{1,2})\s+de\s+(\w+)/i);
      if (m) {
        const dia = parseInt(m[1]), mes = MESES[m[2].toLowerCase()];
        if (!mes) continue;
        const ano = new Date().getFullYear();
        const d = new Date(ano, mes - 1, dia, 23, 59, 0);
        if (d < new Date()) d.setFullYear(ano + 1);
        return d.toISOString();
      }
    }
    return null;
  }

  function mlItens(card) {
    // Tenta os seletores em ordem; usa o primeiro que retornar resultado.
    // Blinda contra o ML renomear classes (ex.: mudança de jul/2026).
    const firstMatch = (...sels) => {
      for (const s of sels) { const r = [...card.querySelectorAll(s)]; if (r.length) return r; }
      return [];
    };

    const labels = firstMatch('.label').map(l => l.innerText.trim());
    // v3.2: o SKU limpo está em .sc-sku-copy__display-value. O container
    // .sc-product-data__sku agora traz o texto "SKU: X" duplicado (um visível
    // e um escondido do tooltip), então ele fica só como fallback.
    const skus   = firstMatch('.sc-sku-copy__display-value', '.sc-product-data__sku', '.sku')
                     .map(s => s.innerText.replace('SKU:', '').trim());

    // Quantidade — primário: classe nova; fallback: classe antiga; último recurso: texto visível "N unidade(s)"
    let unidades = firstMatch('.sc-product-data__qty', '.unit')
                     .map(u => u.innerText.trim()).filter(Boolean);
    if (unidades.length === 0) {
      unidades = ((card.innerText || '').match(/\d+\s*unidades?/gi) || []).map(s => s.trim());
    }

    const isPacote = labels[0]?.toLowerCase().includes('pacote');

    if (isPacote) {
      const itens = [];
      for (let i = 1; i < labels.length; i++)
        itens.push({ titulo: labels[i] || '', sku: skus[i-1] || '', qtd: unidades[i] || '1 unidade' });
      const totalNum = itens.reduce((acc, it) => acc + (parseInt(it.qtd) || 1) * unidadesPorKit(it.titulo, it.sku), 0);
      const temKit = itens.some(it => unidadesPorKit(it.titulo, it.sku) > 1);
      // Com kit no pacote, o total do ML conta itens (não unidades) — usa o calculado
      const totalQtd = temKit
        ? `${totalNum} unidade${totalNum !== 1 ? 's' : ''}`
        : (unidades[0] || `${totalNum} unidade${totalNum !== 1 ? 's' : ''}`);
      return { itens, totalQtd, isPacote: true, temKit };
    }

    const itens = labels.map((titulo, i) => ({ titulo, sku: skus[i] || '', qtd: unidades[i] || '1 unidade' }));
    const totalNum = itens.reduce((acc, it) => acc + (parseInt(it.qtd) || 1) * unidadesPorKit(it.titulo, it.sku), 0);
    const temKit = itens.some(it => unidadesPorKit(it.titulo, it.sku) > 1);
    return { itens, totalQtd: `${totalNum} unidade${totalNum !== 1 ? 's' : ''}`, temKit, isPacote: false };
  }

  let _expandindo = false; // trava contra reentrância (auto-run sobreposto)

  async function mlExpandirPacotes() {
    if (_expandindo) return;
    _expandindo = true;
    try {
      let n = 0;
      document.querySelectorAll('.row-card-container').forEach(card => {
        const labels = [...card.querySelectorAll('.label')].map(l => l.innerText.trim());
        if (!labels[0]?.toLowerCase().includes('pacote')) return;
        // Já expandido? SKU novo do ML (.sc-product-data__sku) ou o antigo (.sku)
        if (card.querySelectorAll('.sc-product-data__sku, .sku').length > 0) return;
        const t = card.querySelector('.toggle-button');
        if (t) { t.click(); n++; }
      });
      if (n > 0) await new Promise(r => setTimeout(r, 600));
    } finally {
      _expandindo = false;
    }
  }

  // ─── ML: Nome de exibição (v3.5) ────────────────────────────
  // Conta ML da Flag Brasil; o ID é o mesmo do callerId da consulta validada.
  const ML_SELLER_ID = '1397863269';

  function mlNomeDaTimeline(dados) {
    const bruto = dados?.bricks?.[0]?.data?.name;
    const nome = typeof bruto === 'string' ? bruto.trim() : '';
    return nome && nome.length <= 150 && /[\p{L}]/u.test(nome) && !/[\r\n]/.test(nome)
      ? nome : '';
  }

  function mlUrlTimeline(vendaId) {
    if (!/^\d+$/.test(vendaId || '')) throw new Error('ID de venda ML inválido');
    const url = new URL('https://vendedores.mercadolivre.com.br/api/messages/packs/' +
      vendaId + '/sellers/' + ML_SELLER_ID + '/timeline');
    url.search = new URLSearchParams({
      locale: 'pt_BR', siteId: 'MLB', deviceType: 'desktop',
      limit: '10', offset: '0', callerId: ML_SELLER_ID,
      sourceId: 'ml', context: 'realtime'
    }).toString();
    return url.href;
  }

  async function mlResolverNome(p) {
    if (p.nomeExibicao) return p.nomeExibicao;
    const vendaId = p.link?.match(/mensagens\/(\d+)/)?.[1];
    const url = mlUrlTimeline(vendaId);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (!res.ok) throw new Error('Timeline ML: HTTP ' + res.status);
      const nome = mlNomeDaTimeline(await res.json());
      if (!nome) throw new Error('Nome de exibição ausente na timeline ML');
      p.nomeExibicao = nome;
      p.nome = nome;
      p.desc = p.desc.replace(/^\*\*Comprador:\*\*/m, () => '**Nome:** ' + nome + '\n**Comprador:**');
      delete p._erroNomeML;
      return nome;
    } finally {
      clearTimeout(timeout);
    }
  }

  // ─── ML: Destinatário real da entrega (v3.7.0) ─────────────────
  function mlIdDetalhe(card, orderId, link) {
    const pedido = String(orderId || '').trim().match(/^#?\s*(\d{10,})$/)?.[1] || '';
    const chat = String(link || '').match(/\/mensagens\/(\d{10,})(?:[/?#]|$)/)?.[1] || '';
    // O ID do link do chat deste card é o mesmo usado na consulta de detalhes
    // validada na listagem. Não o substitui por links de outros itens do pacote.
    if (chat) return chat;
    if (pedido) return pedido;
    const ids = new Set();
    for (const a of [card, ...card.querySelectorAll('a[href]')]) {
      try {
        const url = new URL((a.getAttribute('href') || '').trim(), location.origin);
        if (url.protocol !== 'https:' || !/^(?:www|vendedores)\.mercadolivre\.com\.br$/.test(url.hostname)) continue;
        const id = url.pathname.match(/^\/vendas\/(\d{10,})\/detalhe\/?$/)?.[1];
        if (id) ids.add(id);
      } catch { /* href fora do formato */ }
    }
    return ids.size === 1 ? [...ids][0] : '';
  }

  function mlDestinatarioDoHtml(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const visivel = e => !e.closest('script, style, noscript, template, svg, [hidden], [aria-hidden="true"]');
    const rotulo = /Quem\s+recebe\s*:/i;
    // Mesmo método do console: o elemento mais interno que contém o rótulo
    // inteiro, ainda que haja endereço antes dele no mesmo DIV.
    const elementos = [...doc.querySelectorAll('body *')]
      .filter(visivel)
      .filter(e => rotulo.test(e.textContent))
      .filter(e => ![...e.children].some(c => rotulo.test(c.textContent)));
    const nomes = new Set();
    for (const e of elementos) {
      const partes = e.textContent.split(rotulo);
      if (partes.length !== 2) continue;
      const nome = partes[1].trim().replace(/\s+/g, ' ');
      if (nome && nome.length <= 150 && /\p{L}/u.test(nome)
          && !/[\d*<>:]/.test(nome) && !/^(?:não informado|não disponível|indisponível)$/i.test(nome)) nomes.add(nome);
    }
    return nomes.size === 1 ? [...nomes][0] : '';
  }

  async function mlDescricaoComDestinatario(p) {
    if (!/^\d{10,}$/.test(p.mlDetalheId || '')) {
      console.warn('[VT ML] ID de detalhes não localizado; descrição original mantida.', p._chave);
      return p.desc;
    }
    if (/^\*\*Quem recebe:\*\*/im.test(p.desc)) return p.desc;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const url = 'https://vendedores.mercadolivre.com.br/vendas/' + p.mlDetalheId + '/detalhe';
      const res = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const nome = mlDestinatarioDoHtml(await res.text());
      if (!nome) throw new Error('Destinatário ausente ou ambíguo');
      return p.desc.replace(/^(\*\*Comprador:\*\*[^\r\n]*)/m, (_, comprador) => comprador + '\n**Quem recebe:** ' + nome);
    } catch (e) {
      console.warn('[VT ML] Destinatário não localizado; descrição original mantida.', p._chave, 'ID consultado:', p.mlDetalheId, e.message);
      return p.desc;
    } finally {
      clearTimeout(timeout);
    }
  }

  function mlScrape() {
    const mapa = new Map();
    document.querySelectorAll('.row-card-container').forEach(card => {
      const botoes = [...card.querySelectorAll('button, a')].map(b => b.innerText.trim().toLowerCase());
      const isPersonalizado = botoes.some(b => BOTOES_ML.some(p => b.includes(p)));
      const isReclamacao    = botoes.some(b => b.includes('atender reclamação'));
      if (!isPersonalizado && !isReclamacao) return;

      // v3.2: o ML trocou .buyer-name por .sc-buyer-identification__nickname.
      // O Nick continua sendo a identidade usada para Mais Compras, mas não o título final.
      // textContent pega o Nick inteiro, mesmo quando a tela o corta com "...".
      // Mantém .buyer-name como fallback caso o ML volte atrás.
      const nome = (
        card.querySelector('.sc-buyer-identification__nickname')?.textContent ||
        card.querySelector('.buyer-name')?.textContent || ''
      ).trim();

      const orderId = card.querySelector('.left-column__pack-id')?.innerText.trim() || '';

      // v2.5: usa a propriedade .href (sempre absoluta) em vez de getAttribute —
      // se o ML emitir href relativo, o link ia pro card quebrado.
      let   link    = card.querySelector('.right-column__messenger a')?.href;
      // v3.2: se a venda não tiver o botão de mensagens, monta o link do chat
      // pelo número do pedido (mesmo formato que o ML usa), em vez de descartar.
      if (!link && orderId) {
        const num = orderId.replace(/\D/g, '');
        if (num) link = `https://www.mercadolivre.com.br/vendas/novo/mensagens/${num}`;
      }
      if (link) link = link.replace(/&amp;/g, '&');
      const data    = card.querySelector('.left-column__order-date')?.innerText.trim() || '';
      if (!nome || !link) return;

      // v3.2: Identificador do envio (ex.: #48182212099).
      const envio = (
        card.querySelector('[data-testid="shipment-id-trigger"]')?.textContent ||
        card.querySelector('.left-column__shipment-id')?.textContent?.match(/#\d+/)?.[0] || ''
      ).trim();

      const dueDate = mlDueDate(card);
      const { itens, totalQtd, isPacote, temKit } = mlItens(card);
      const desc = [
        isReclamacao ? '⚠️ RECLAMAÇÃO ABERTA' : '',
        `**Comprador:** ${nome}`,
        `**Data:** ${data}`,
        `**Pedido:** ${orderId}`,
        envio ? `**Identificador do envio:** ${envio}` : '',
        `**Chat ML:** ${link}`,
        '',
        '**ITENS:**',
        ...itens.map(it => `- ${it.titulo}${it.sku ? ` | SKU: ${it.sku}` : ''} | ${it.qtd}`),
        '',
        `**TOTAL:** ${totalQtd}`,
      ].filter(l => l !== '').join('\n');

      // v2.5: dedup pelo ID da venda, não pela URL inteira. O ML trocou o domínio
      // (www → vendedores), então comparar URL faria todo card antigo parecer novo
      // e duplicaria o quadro. O ID já é capturado dos cards antigos pelo regex de
      // IDs em getDadosExistentes(), então funciona com os dois formatos de link.
      const vendaId = link.match(/mensagens\/(\d+)/)?.[1];
      const mlDetalheId = mlIdDetalhe(card, orderId, link);
      mapa.set(link, { nome, comprador: nome, link, data, compraEm:dataCompraTexto(data), orderId, mlDetalheId, envio, dueDate, itens, totalQtd, isPacote, temKit, isReclamacao, desc, _chave: vendaId || link });
    });
    return [...mapa.values()];
  }

  // ─── Shopee: scrape ───────────────────────────────────────────
  // v3.4 — Idioma da página. O Chrome/Edge, ao traduzir, marca o <html>
  // (classe translated-ltr/rtl no Chrome, atributos _msttexthash no Edge).
  // Só isso conta como "traduzida": o atributo lang sozinho não é confiável.
  let _ignorarTraducao = false; // "Continuar mesmo assim" vale até recarregar a página

  function spInfoIdioma() {
    const html = document.documentElement;
    const lang = (html.getAttribute('lang') || '').trim().toLowerCase();
    let traduzida = html.classList.contains('translated-ltr') || html.classList.contains('translated-rtl');
    try { if (!traduzida && document.querySelector('[_msttexthash]')) traduzida = true; } catch { /* seletor não suportado */ }
    return { lang: lang || '(vazio)', traduzida };
  }

  // v3.4 — Descobre se as datas da página estão em DD/MM/AAAA ou MM/DD/AAAA.
  // Todas as datas da página usam o mesmo formato, então basta UMA com dia > 12
  // (ex.: 25/10/2026) para saber. Sem nenhuma, cai no idioma e, por último, no
  // padrão brasileiro (DD/MM) — o comportamento de sempre.
  function spFormatoDatas() {
    const info = spInfoIdioma();
    const texto = [...document.querySelectorAll('.order-card')].map(c => c.innerText || '').join('\n');
    let dmy = 0, mdy = 0;
    for (const m of texto.matchAll(/(\d{1,2})\/(\d{1,2})\/(\d{4})/g)) {
      const a = parseInt(m[1]), b = parseInt(m[2]);
      if (a > 12 && b <= 12) dmy++;
      else if (b > 12 && a <= 12) mdy++;
    }
    let fmt = 'dmy', base = 'padrao';
    if (dmy && !mdy)      { fmt = 'dmy'; base = 'pagina'; }
    else if (mdy && !dmy) { fmt = 'mdy'; base = 'pagina'; }
    else if (dmy && mdy)  { fmt = 'dmy'; base = 'conflito'; }
    else if (info.traduzida) { fmt = 'mdy'; base = 'idioma'; }
    return { fmt, base, traduzida: info.traduzida, lang: info.lang, evidencias: { dmy, mdy } };
  }

  // Data "plausível" para um pedido pendente: de 30 dias atrás a 120 dias à frente.
  function spPlausivel(d) {
    const agora = Date.now();
    return d.getTime() >= agora - 30 * 864e5 && d.getTime() <= agora + 120 * 864e5;
  }

  // Datas escritas por extenso ("3 de nov de 2026", "Nov 3, 2026"). Só é usado
  // quando não há data numérica — antes, nesses casos, o card saía sem vencimento.
  const SP_MESES = { jan:1, fev:2, feb:2, mar:3, abr:4, apr:4, mai:5, may:5, jun:6, jul:7, ago:8, aug:8, set:9, sep:9, out:10, oct:10, nov:11, dez:12, dec:12 };
  function spDataTextual(txt) {
    const s = (txt || '').toLowerCase();
    const tentativas = [
      { re: /(\d{1,2})\s*(?:de\s+)?([a-zç]{3,})\.?,?\s*(?:de\s+)?(\d{4})/, ordem: ['d', 'm', 'a'] },
      { re: /([a-zç]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/,       ordem: ['m', 'd', 'a'] },
    ];
    for (const { re, ordem } of tentativas) {
      const m = s.match(re);
      if (!m) continue;
      const v = {};
      ordem.forEach((k, i) => { v[k] = m[i + 1]; });
      const mes = SP_MESES[String(v.m).slice(0, 3)];
      if (!mes) continue;
      return new Date(parseInt(v.a), mes - 1, parseInt(v.d), 23, 59, 0);
    }
    return null;
  }

  // Devolve { iso, incerta }. `incerta` = a leitura DD/MM × MM/DD não foi
  // confirmada pela página (a data foi escolhida por idioma/plausibilidade).
  function spDueDateInfo(card, fmtInfo) {
    const info = fmtInfo || { fmt: 'dmy', base: 'padrao' };
    const txt = card.querySelector('.status-description')?.innerText?.trim() || '';
    const mk = (ano, mes, dia) => new Date(ano, mes - 1, dia, 23, 59, 0);

    const m = txt.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (m) {
      const a = parseInt(m[1]), b = parseInt(m[2]), ano = parseInt(m[3]);
      if (a > 12 && b > 12) return { iso: null, incerta: false };
      let d, incerta = false;
      if (a > 12)        d = mk(ano, b, a);   // só pode ser DD/MM
      else if (b > 12)   d = mk(ano, a, b);   // só pode ser MM/DD
      else if (a === b)  d = mk(ano, a, b);   // igual nos dois formatos
      else {
        const dmy = info.fmt === 'dmy';
        let escolhida = dmy ? mk(ano, b, a) : mk(ano, a, b);
        const outra   = dmy ? mk(ano, a, b) : mk(ano, b, a);
        if (info.base !== 'pagina') {
          if (!spPlausivel(escolhida) && spPlausivel(outra)) { escolhida = outra; incerta = true; }
          else if (!spPlausivel(escolhida)) incerta = true;
          else if (info.base === 'idioma' || info.base === 'conflito') incerta = true;
        }
        d = escolhida;
      }
      return { iso: d.toISOString(), incerta };
    }
    const t = spDataTextual(txt);
    return { iso: t ? t.toISOString() : null, incerta: false };
  }

  function spDueDate(card, fmtInfo) {
    return spDueDateInfo(card, fmtInfo).iso;
  }

  function spItens(card) {
    const nomes = [...card.querySelectorAll('.item-name')].map(e => e.innerText.trim());
    const skus  = [...card.querySelectorAll('.item-description')].map(e => e.innerText.trim());
    const qtds  = [...card.querySelectorAll('.item-amount')].map(e => e.innerText.trim());
    const itens = nomes.map((titulo, i) => ({ titulo, sku: skus[i] || '', qtd: qtds[i] || 'x1' }));
    const totalNum = itens.reduce((acc, it) => {
      const n = parseInt(String(it.qtd).replace(/x/i, ''));
      return acc + (isNaN(n) ? 1 : n) * unidadesPorKit(it.titulo, it.sku);
    }, 0);
    const temKit = itens.some(it => unidadesPorKit(it.titulo, it.sku) > 1);
    return { itens, totalQtd: `${totalNum} unidade${totalNum !== 1 ? 's' : ''}`, temKit };
  }

  // ─── Shopee: nome do destinatário (v3.6.0) ─────────────────────
  // O SN público continua sendo a chave do pedido; a API usa o ID interno numérico.
  function spIdNumerico(valor) {
    if (typeof valor === 'number' && !Number.isSafeInteger(valor)) return '';
    const id = String(valor ?? '').trim();
    return /^\d{8,}$/.test(id) ? id : '';
  }

  function spIdInterno(card, pedidoId) {
    const ids = new Set();
    const guardar = valor => {
      const id = spIdNumerico(valor);
      if (id) ids.add(id);
    };
    // Primeira opção: link de detalhes dentro do próprio card, nunca de outro card.
    for (const a of [card, ...card.querySelectorAll('a[href]')]) {
      try {
        const u = new URL((a.getAttribute('href') || '').trim(), location.origin);
        if (u.origin !== location.origin) continue;
        guardar(u.pathname.match(/^\/portal\/sale\/order\/(\d+)\/?$/)?.[1]);
      } catch { /* href fora do formato */ }
    }
    // Alguns layouts guardam o ID em atributos de dados do próprio card.
    for (const e of [card, ...card.querySelectorAll('[data-order-id], [data-orderid]')]) {
      guardar(e.getAttribute('data-order-id'));
      guardar(e.getAttribute('data-orderid'));
    }
    if (ids.size) return ids.size === 1 ? [...ids][0] : '';

    // Em listas que usam navegação React (sem href), procura apenas registros
    // que tenham o SN público EXATO do card junto do ID interno.
    // Se a estrutura mudar ou houver mais de um candidato, não adivinha.
    const visto = new WeakSet();
    let limite = 1800;
    const sn = String(pedidoId).trim().toUpperCase();
    function visitar(o, profundidade = 0) {
      if (!o || typeof o !== 'object' || profundidade > 7 || limite-- <= 0 || visto.has(o)) return;
      visto.add(o);
      if (typeof o.nodeType === 'number' || o.$$typeof) return;
      const snObj = o.order_sn ?? o.orderSn ?? o.orderSN;
      if (typeof snObj === 'string' && snObj.trim().toUpperCase() === sn) {
        guardar(o.order_id ?? o.orderId ?? o.orderID);
      }
      for (const k of Object.keys(o)) {
        if (k === 'children' || k === 'return' || k === 'sibling' || k === 'stateNode' || k === '_owner') continue;
        visitar(o[k], profundidade + 1);
        if (limite <= 0) break;
      }
    }
    const elementos = [card, card.querySelector('.order-sn')].filter(Boolean);
    for (const el of elementos) {
      try {
        for (const k of Object.keys(el)) {
          if (k.startsWith('__reactProps$')) visitar(el[k]);
          if (k.startsWith('__reactFiber$')) {
            let fibra = el[k];
            for (let nivel = 0; fibra && nivel < 10 && limite > 0; nivel++, fibra = fibra.return) {
              visitar(fibra.memoizedProps);
              visitar(fibra.pendingProps);
            }
          }
        }
      } catch { /* estado interno indisponível: mantém a descrição original */ }
    }
    return ids.size === 1 ? [...ids][0] : '';
  }

  function spNomeDestinatario(dados, pedidoId) {
    const nomes = new Set();
    const sns = new Set();
    function visitar(o) {
      if (!o || typeof o !== 'object') return;
      for (const [k, v] of Object.entries(o)) {
        if (k === 'buyer_address_name' && typeof v === 'string') {
          const nome = v.trim();
          if (nome && nome.length <= 150 && /\p{L}/u.test(nome) && !/[\r\n*]/.test(nome)) nomes.add(nome);
        }
        if ((k === 'order_sn' || k === 'orderSn' || k === 'orderSN') && typeof v === 'string')
          sns.add(v.trim().toUpperCase());
        if (v && typeof v === 'object') visitar(v);
      }
    }
    visitar(dados);
    // Se a resposta expõe o SN, impede associar o nome de outro pedido.
    if (sns.size && !sns.has(String(pedidoId).trim().toUpperCase())) return '';
    return nomes.size === 1 ? [...nomes][0] : '';
  }

  function spItensAPI(dados, p) {
    const d = dados?.data;
    if (!d || !Array.isArray(d.order_items) || !d.order_items.length) throw new Error('Itens ausentes');
    const sn = d.order_sn ?? d.orderSn ?? d.orderSN;
    if (sn != null && String(sn).trim().toUpperCase() !== String(p.pedidoId).trim().toUpperCase()) throw new Error('Pedido divergente');
    if (d.order_id != null && String(d.order_id) !== String(p.spOrderId)) throw new Error('ID interno divergente');
    const limpar = v => typeof v === 'string' ? v.replace(/[\r\n]+/g, ' ').trim() : '';
    const itens = d.order_items.map(i => {
      if (i.is_virtual_sku || i.is_replacement_item || i.is_add_on_sub_item || i.bundle_deal_id || i.item_list?.length || i.bundle_deal_model?.length || i.bundle_deal_product?.length) throw new Error('Estrutura de item especial: conferir manualmente');
      const titulo = limpar(i.product?.name);
      const variacao = limpar(i.item_model?.name);
      const sku = limpar(i.item_model?.sku) || limpar(i.product?.sku);
      const qtd = Number(i.amount);
      if (!titulo || !sku || !Number.isSafeInteger(qtd) || qtd < 1 || !i.item_id || !i.model_id) throw new Error('Item incompleto');
      if (i.product?.item_id != null && String(i.product.item_id) !== String(i.item_id)) throw new Error('Produto divergente');
      if (i.item_model?.model_id != null && String(i.item_model.model_id) !== String(i.model_id)) throw new Error('Variação divergente');
      return { titulo, sku, variacao, qtd: 'x' + qtd };
    });
    const total = itens.reduce((a,i) => a + Number(i.qtd.slice(1)) * unidadesPorKit(i.variacao || i.titulo, i.sku), 0);
    return { itens, totalQtd: total + ' unidade' + (total === 1 ? '' : 's') };
  }

  function spCompraEm(dados,p) {
    const d=dados?.data;
    if(!d||typeof d!=='object')return null;
    const sn=d.order_sn??d.orderSn??d.orderSN;
    if(sn!=null&&String(sn).trim().toUpperCase()!==String(p.pedidoId).trim().toUpperCase())return null;
    if(d.order_id!=null&&String(d.order_id)!==String(p.spOrderId))return null;
    // Somente campos explícitos de criação da compra, nunca pagamento/envio.
    const roots=[d,d.order_info,d.order_basic_info,d.order_detail,d.order_time];
    const values=new Set();
    for(const o of roots)if(o&&typeof o==='object')for(const k of ['order_create_time','create_time','order_created_time','order_creation_time','order_place_time','purchase_time']){
      const v=o[k];
      if(v==null||v==='')continue;
      let ts=null;
      if(/^\d{10}$/.test(String(v)))ts=Number(v)*1000;
      else if(/^\d{13}$/.test(String(v)))ts=Number(v);
      else if(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(v)&&/(Z|[+-]\d{2}:?\d{2})$/i.test(v))ts=Date.parse(v);
      if(Number.isFinite(ts)&&ts>=Date.UTC(2015,0,1)&&ts<=Date.now()+300000)values.add(ts);
    }
    return values.size===1?[...values][0]:null;
  }

  async function spDescricaoComNome(p) {
    let desc = p.desc;
    const sinalizar = motivo => {
      console.warn('[VT Shopee] CONFERIR ITENS:', p.pedidoId, motivo);
      return '⚠️ CONFERIR ITENS SHOPEE — dados não validados pela API\n' + desc;
    };
    if (!p.spOrderId) return sinalizar('ID interno ausente');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const url = new URL('/api/v3/order/get_one_order', location.origin);
      url.searchParams.set('order_id', p.spOrderId);
      const res = await fetch(url.href, { credentials: 'include', signal: controller.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const dados = await res.json();
      p.compraEm=spCompraEm(dados,p);
      const nome = spNomeDestinatario(dados, p.pedidoId);
      if (nome) desc = desc.replace(/^\*\*Comprador:\*\*/m, () => '**Nome:** ' + nome + '\n**Comprador:**');
      const validado = spItensAPI(dados, p);
      p.itens=validado.itens; p.totalQtd=validado.totalQtd;
      const bloco = ['**ITENS:**', ...validado.itens.map(i => '- ' + i.titulo + ' | SKU: ' + i.sku + (i.variacao ? ' | Variação: ' + i.variacao : '') + ' | ' + i.qtd), '', '**TOTAL:** ' + validado.totalQtd].join('\n');
      const re = /^\*\*ITENS:\*\*[\s\S]*?^\*\*TOTAL:\*\*[^\r\n]*/m;
      if (!re.test(desc)) throw new Error('Bloco ITENS/TOTAL ausente');
      const anterior = desc.match(re)[0];
      if (anterior.replace(/\s+/g,' ').trim() !== bloco.replace(/\s+/g,' ').trim()) console.warn('[VT Shopee] ITENS ajustados pela API:', p.pedidoId);
      return desc.replace(re, () => bloco);
    } catch (e) {
      return sinalizar(e.message);
    } finally {
      clearTimeout(timeout);
    }
  }

  function spScrape() {
    const mapa = new Map();
    const fmtInfo = spFormatoDatas(); // v3.4: formato de data da página
    console.log('[VT] Shopee — formato de data:', fmtInfo.fmt.toUpperCase(), `(base: ${fmtInfo.base}, traduzida: ${fmtInfo.traduzida}, lang: ${fmtInfo.lang})`);
    document.querySelectorAll('.order-card').forEach(card => {
      const sobEncomenda = [...card.querySelectorAll('*')]
        .some(e => e.children.length === 0 && e.innerText?.trim() === 'Sob encomenda');
      if (!sobEncomenda) return;

      const nome     = card.querySelector('.buyer-username')?.innerText?.trim();
      const snTexto  = card.querySelector('.order-sn')?.innerText?.trim() || '';
      const idMatch  = snTexto.match(/ID do Pedido\s+(\S+)/i);
      const pedidoId = idMatch ? idMatch[1] : null;
      if (!nome || !pedidoId) return;

      const { iso: dueDate, incerta: dataIncerta } = spDueDateInfo(card, fmtInfo);
      const { itens, totalQtd, temKit } = spItens(card);
      const desc = [
        `**Comprador:** ${nome}`,
        `**ID do Pedido:** ${pedidoId}`,
        `**Croqui:** marrom`,
        '',
        '**ITENS:**',
        ...itens.map(it => `- ${it.titulo}${it.sku ? ` | SKU: ${it.sku}` : ''} | ${it.qtd}`),
        '',
        `**TOTAL:** ${totalQtd}`,
      ].join('\n');

      const spOrderId = spIdInterno(card, pedidoId);
      mapa.set(pedidoId, { nome, pedidoId, spOrderId, itens, totalQtd, temKit, dueDate, dataIncerta, desc, _chave: pedidoId });
    });
    return [...mapa.values()];
  }

  // ─── Paginação ─────────────────────────────────────────────
  function temProximaPagina() {
    // ML: verifica se o botão "Seguinte" NÃO está desabilitado
    const mlNextDisabled = document.querySelector(
      '.andes-pagination__button--next.andes-pagination__button--disabled'
    );
    if (mlNextDisabled) return null;

    const todos = [...document.querySelectorAll('a, button')];
    return todos.find(e => {
      const t = e.innerText.trim().toLowerCase();
      return (t === 'seguinte' || t === 'next' || t === '>')
        && !e.disabled && !e.closest('[disabled]') && e.offsetParent !== null;
    }) || document.querySelector(
      '.andes-pagination__button--next:not(.andes-pagination__button--disabled) a, ' +
      'button.shopee-mini-page-controller__next-btn:not([disabled])'
    ) || null;
  }

  function clicarProximaPagina() {
    const btn = temProximaPagina();
    if (btn) { btn.click(); return true; }
    return false;
  }

  // Navega até a última página (para modo decrescente)

  function getPaginaAtual() {
    // ML: classe --current
    const atual = document.querySelector(
      '.andes-pagination__button--current, [class*="pagination"] [class*="current"], [class*="pagination"] [class*="active"]'
    );
    if (atual) {
      const n = parseInt(atual.innerText.trim());
      if (!isNaN(n)) return n;
    }
    // Fallback: se não tem paginação, é página 1
    return 1;
  }

  function paginaTemConteudo() {
    // Verifica se a página tem cards de venda visíveis
    if (PLATAFORMA === 'ml') {
      return document.querySelectorAll('.row-card-container').length > 0;
    } else {
      return document.querySelectorAll('.order-card').length > 0;
    }
  }

  // ─── UI: avisos (v3.4) ────────────────────────────────────────
  // Página da Shopee traduzida pelo navegador: datas e textos podem sair errados.
  function showAvisoTraducao(info, aoContinuar) {
    const ui = criarUI();
    ui.appendChild(el('div', { color: '#ffaa00', fontWeight: 'bold', marginBottom: '8px' }, '⚠️ Página traduzida'));
    ui.appendChild(el('div', { color: '#bbb', fontSize: '12px', marginBottom: '14px', lineHeight: '1.5' },
      `O navegador está traduzindo esta página (idioma: ${info.lang}). Isso muda o formato das datas e pode alterar nomes e textos dos pedidos. ` +
      'Clique no ícone de tradução na barra de endereço → "Mostrar original" (ou "Nunca traduzir este site") e rode de novo.'));
    const bCont = mkBtn('Continuar mesmo assim', { background: '#2a1a00', border: '1px solid #7a4400', color: '#ffaa00' });
    bCont.addEventListener('click', aoContinuar);
    ui.appendChild(bCont);
    const b = mkBtn('Fechar', { background: 'transparent', border: '1px solid #2a2a2a', color: '#888' });
    b.addEventListener('click', rm);
    ui.appendChild(b);
  }

  // Tudo já existe no Trello — mas dá para escolher vendas e readicionar.
  function showTudoExiste(jaLista, listas, dadosPreview) {
    const ui = criarUI();
    ui.appendChild(el('div', { color: '#34d399', fontWeight: 'bold', marginBottom: '8px' }, '✔ Tudo já está no Trello!'));
    ui.appendChild(el('div', { color: '#999', fontSize: '12px', marginBottom: '14px' }, 'Todos os pedidos já têm card criado.'));
    const bRe = mkBtn('🔁 Escolher vendas para readicionar', { background: '#1a1a2a', border: '1px solid #3a3a6a', color: '#9a9aff' });
    bRe.addEventListener('click', () => showPreview([], jaLista.length, listas, jaLista, dadosPreview));
    ui.appendChild(bRe);
    const b = mkBtn('Fechar', { background: 'transparent', border: '1px solid #2a2a2a', color: '#888' });
    b.addEventListener('click', rm);
    ui.appendChild(b);
  }

  // ─── UI: preview ──────────────────────────────────────────────
  // v3.4: cada venda tem uma caixa de seleção. As NOVAS vêm marcadas; as que já
  // existem no Trello ficam num grupo recolhido, desmarcadas — marque uma para
  // readicionar só ela. Tem filtro de texto e "Marcar/Desmarcar todos".
  // Obs.: venda readicionada não recebe a etiqueta "mais compras" automática
  // (o card antigo dela mesma seria contado como "compra anterior").
  function showPreview(novos, jaExistem, listas, existentesLista = [], dadosPreview = null) {
    const ui = criarUI();

    const header = el('div', { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' });
    header.appendChild(el('span', { color: cfg.ACCENT, fontWeight: 'bold' }, cfg.LABEL));
    header.appendChild(el('span', { color: '#999', fontSize: '11px' }, `${novos.length} novo(s) · ${jaExistem} já existe(m)`));
    ui.appendChild(header);

    // Indicador do board
    ui.appendChild(el('div', { color: '#666', fontSize: '10px', marginBottom: '12px' },
      `📌 Board: ${cfg.BOARD_ID}`));
    if (dadosPreview) ui.appendChild(el('div', { color: '#34d399', fontSize: '10px', marginBottom: '8px' },
      'Histórico compartilhado V2 sincronizado.'));

    // Aviso: formato da data de vencimento ficou incerto (Shopee)
    const incertas = [...novos, ...existentesLista].filter(p => p.dataIncerta).length;
    if (incertas > 0) {
      ui.appendChild(el('div', {
        padding: '8px 10px', background: '#2a1a00', border: '1px solid #7a4400', borderRadius: '7px',
        color: '#ffaa00', fontSize: '11px', marginBottom: '10px', lineHeight: '1.4',
      }, `⚠️ ${incertas} venda(s) com data de vencimento incerta (DD/MM × MM/DD). Confira as marcadas com ⚠️ antes de criar.`));
    }

    // ── barra: filtro + marcar/desmarcar todos ──
    const barra = el('div', { display: 'flex', gap: '6px', marginBottom: '6px' });
    const busca = document.createElement('input');
    busca.type = 'text';
    busca.placeholder = '🔎 Filtrar: nick, SKU, pedido...';
    Object.assign(busca.style, {
      flex: '1', minWidth: '0', padding: '7px 10px', background: '#1a1a1a', border: '1px solid #333',
      borderRadius: '7px', color: '#fff', fontFamily: 'monospace', fontSize: '11px',
      outline: 'none', boxSizing: 'border-box',
    });
    barra.appendChild(busca);
    const bTodos = el('button', {
      padding: '7px 10px', background: '#222', border: '1px solid #444', borderRadius: '7px',
      color: '#ccc', cursor: 'pointer', fontFamily: 'monospace', fontSize: '11px', whiteSpace: 'nowrap',
    }, 'Desmarcar novos');
    barra.appendChild(bTodos);
    ui.appendChild(barra);

    const contador = el('div', { color: '#999', fontSize: '11px', marginBottom: '6px' });
    ui.appendChild(contador);

    // ── linhas ──
    const linhas = []; // { p, cb, row, grupo, busca, oculto }
    let existeAberto = novos.length === 0 && existentesLista.length > 0;

    function montarLinha(p, grupo) {
      const row = el('div', {
        display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '10px',
        background: '#1a1a1a', borderRadius: '7px', marginBottom: '6px',
      });

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = grupo === 'novo';
      Object.assign(cb.style, { marginTop: '3px', cursor: 'pointer', flexShrink: '0' });
      cb.addEventListener('change', atualizarSel);
      row.appendChild(cb);

      const corpo = el('div', { flex: '1', minWidth: '0', cursor: 'pointer' });
      corpo.addEventListener('click', () => { cb.checked = !cb.checked; atualizarSel(); });

      const top = el('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' });
      top.appendChild(el('span', { color: '#fff', fontWeight: 'bold' }, p.nome));
      if (p.data) top.appendChild(el('span', { color: '#999', fontSize: '11px' }, p.data));
      corpo.appendChild(top);
      if (p.comprador && p.nomeExibicao) corpo.appendChild(el('div', { color: '#999', fontSize: '11px' }, `Comprador: ${p.comprador}`));
      if (p._erroNomeML) corpo.appendChild(el('div', { color: '#ffaa00', fontSize: '11px' }, '⚠️ Nome não localizado; nova tentativa ao criar.'));

      p.itens.forEach(it => {
        const linha = el('div', { fontSize: '11px', color: '#bbb', marginTop: '3px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
        linha.textContent = `• ${it.titulo}${it.sku ? ' | '+it.sku : ''} | ${it.qtd}`;
        corpo.appendChild(linha);
      });

      const chips = el('div', { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' });

      if (grupo === 'existe') {
        const onde = p._origemCard ? `: ${p._origemCard.length > 24 ? p._origemCard.slice(0, 24) + '…' : p._origemCard}` : '';
        chips.appendChild(el('div', { padding: '2px 8px', background: '#222', border: '1px solid #444', borderRadius: '4px', color: '#999', fontSize: '11px' }, `${p._arquivado ? '📦 arquivado' : p._historicoLocal ? '⏭ histórico local' : '⏭ já no Trello'}${onde}`));
      }

      if (p.isReclamacao)
        chips.appendChild(el('div', { padding: '2px 8px', background: '#2a0000', border: '1px solid #7a0000', borderRadius: '4px', color: '#ff5c5c', fontSize: '11px', fontWeight: 'bold' }, '⚠️ Reclamação'));

      if (p.maisCompras)
        chips.appendChild(el('div', { padding: '2px 8px', background: '#001a3a', border: '1px solid #0047b3', borderRadius: '4px', color: '#7ab8ff', fontSize: '11px', fontWeight: 'bold' }, '🔁 Mais compras'));

      chips.appendChild(el('div', { padding: '2px 8px', background: '#1e2a1e', border: '1px solid #2a4a2a', borderRadius: '4px', color: '#34d399', fontSize: '11px' }, `📦 ${p.totalQtd}`));

      if (p.temKit)
        chips.appendChild(el('div', { padding: '2px 8px', background: '#2a1a2a', border: '1px solid #7a447a', borderRadius: '4px', color: '#e879f9', fontSize: '11px', fontWeight: 'bold' }, '🧩 Kit — total ajustado'));

      if (p.isPacote)
        chips.appendChild(el('div', { padding: '2px 8px', background: '#1a1a2a', border: '1px solid #2a2a5a', borderRadius: '4px', color: '#7a9fff', fontSize: '11px' }, '🔀 Pacote'));
      else if (p.itens?.length > 1)
        chips.appendChild(el('div', { padding: '2px 8px', background: '#1a1a2a', border: '1px solid #2a2a5a', borderRadius: '4px', color: '#7a9fff', fontSize: '11px' }, `🔀 ${p.itens.length} itens`));

      if (p.dueDate)
        chips.appendChild(el('div', { padding: '2px 8px', background: '#2a1a00', border: '1px solid #7a4400', borderRadius: '4px', color: '#ffaa00', fontSize: '11px' }, `📅 ${p.dataIncerta ? '⚠️ ' : ''}Vence ${formatarData(p.dueDate)}`));

      corpo.appendChild(chips);
      row.appendChild(corpo);

      const textoBusca = normTxt([p.nome, p.comprador, p.orderId, p.pedidoId, p.envio, ...p.itens.map(it => `${it.titulo} ${it.sku}`)].filter(Boolean).join(' '));
      linhas.push({ p, cb, row, grupo, busca: textoBusca, oculto: false });
      return row;
    }

    const wrap = el('div', { maxHeight: '260px', overflowY: 'auto', marginBottom: '14px' });
    const grupoNovos = el('div');
    novos.forEach(p => grupoNovos.appendChild(montarLinha(p, 'novo')));
    wrap.appendChild(grupoNovos);

    const grupoExiste = el('div', { display: existeAberto ? 'block' : 'none' });
    let bToggleExiste = null;
    function rotuloToggle() {
      if (bToggleExiste) bToggleExiste.textContent =
        `${existeAberto ? '▾' : '▸'} Já no Trello (${existentesLista.length}) — seleção individual + confirmação`;
    }
    function setExisteAberto(v) {
      existeAberto = v;
      grupoExiste.style.display = v ? 'block' : 'none';
      rotuloToggle();
      atualizarSel();
    }
    if (existentesLista.length > 0) {
      bToggleExiste = el('button', {
        width: '100%', padding: '7px', background: '#161616', border: '1px solid #2a2a2a', borderRadius: '7px',
        color: '#999', cursor: 'pointer', fontFamily: 'monospace', fontSize: '11px', marginBottom: '6px', textAlign: 'left',
      });
      rotuloToggle();
      bToggleExiste.addEventListener('click', () => setExisteAberto(!existeAberto));
      wrap.appendChild(bToggleExiste);
      existentesLista.forEach(p => grupoExiste.appendChild(montarLinha(p, 'existe')));
      wrap.appendChild(grupoExiste);
    }
    ui.appendChild(wrap);

    if (existentesLista.length === 0 && jaExistem > 0)
      ui.appendChild(el('div', { padding: '8px 10px', background: '#1a1a1a', borderRadius: '7px', marginBottom: '12px', color: '#999', fontSize: '11px', textAlign: 'center' }, `⏭ ${jaExistem} já existem no Trello`));

    ui.appendChild(el('div', { color: '#bbb', fontSize: '11px', marginBottom: '6px' }, 'ENVIAR PARA A LISTA:'));
    const sel = document.createElement('select');
    Object.assign(sel.style, { width: '100%', padding: '10px', background: '#1a1a1a', border: '1px solid #333', borderRadius: '7px', color: '#fff', fontFamily: 'monospace', fontSize: '13px', marginBottom: '10px', cursor: 'pointer' });
    const ultimaLista = getCreds().ULTIMA_LISTA;
    listas.forEach(l => {
      const o = document.createElement('option');
      o.value = l.id; o.textContent = l.name;
      if (l.id === ultimaLista) o.selected = true;
      sel.appendChild(o);
    });
    ui.appendChild(sel);

    const bEnviar = mkBtn('', { background: PLATAFORMA === 'ml' ? '#0052cc' : cfg.ACCENT, color: '#fff' });

    // Venda visível = não filtrada e (do grupo "novo" ou grupo "já existe" aberto)
    const visivel = l => !l.oculto && (l.grupo === 'novo' || existeAberto);

    function atualizarSel() {
      const nSel = linhas.filter(l => l.cb.checked).length;
      contador.textContent = `${nSel} de ${linhas.length} venda(s) selecionada(s)`;
      bEnviar.textContent = `🚀 Criar ${nSel} card(s) no Trello`;
      bEnviar.disabled = nSel === 0;
      bEnviar.style.opacity = nSel === 0 ? '0.4' : '1';
      bEnviar.style.cursor = nSel === 0 ? 'not-allowed' : 'pointer';
      const vis = linhas.filter(l => l.grupo === 'novo' && visivel(l));
      bTodos.textContent = (vis.length > 0 && vis.every(l => l.cb.checked)) ? 'Desmarcar novos' : 'Marcar novos';
      bTodos.disabled = !vis.length;
    }

    bTodos.addEventListener('click', () => {
      const vis = linhas.filter(l => l.grupo === 'novo' && visivel(l));
      const marcar = !(vis.length > 0 && vis.every(l => l.cb.checked));
      vis.forEach(l => { l.cb.checked = marcar; });
      atualizarSel();
    });

    busca.addEventListener('input', () => {
      const q = normTxt(busca.value);
      linhas.forEach(l => {
        l.oculto = !!q && !l.busca.includes(q);
        l.row.style.display = l.oculto ? 'none' : 'flex';
      });
      // achou algo entre as já existentes? abre o grupo para poder marcar
      if (q && !existeAberto && linhas.some(l => l.grupo === 'existe' && !l.oculto)) setExisteAberto(true);
      else atualizarSel();
    });

    bEnviar.addEventListener('click', async () => {
      const selecionados = linhas.filter(l => l.cb.checked).map(l => l.p);
      if (!selecionados.length) return;
      bEnviar.disabled = true;
      const novosSel = selecionados.filter(p => !p._jaExiste);
      const naoSel = novos.length - novosSel.length;
      GM_setValue(`ULTIMA_LISTA_${PLATAFORMA}`, sel.value); // salva última lista usada
      showLoading('Preparando lançamento...');
      let ok = 0, err = 0, pulados = 0, retro = 0, tentados = 0, erro = '';
      const criadosNovos = [];
      try {
        await comTravaQuadro(async boardId => {
          if (dadosPreview && dadosPreview.boardId !== boardId)
            throw new Error('Quadro alterado desde o preview. Reabra o lançador.');
          const dados = await getDadosExistentes(boardId,
            !dadosPreview || Date.now()-dadosPreview.consultadoEm>5000);
          aplicarHistorico(dados); // outra aba pode ter lançado desde o preview
          await prepararLog(dados);
          showLoading('Criando cards...');
          for (const p of selecionados) {
            tentados++;
            try {
              const c = await criarCard(p, sel.value, dados);
              if (c.ignorado) pulados++;
              else if (c.id) { ok++; if (!p._jaExiste) criadosNovos.push(p); if(c.erroLog){err++;erro='Venda criada; log pendente: '+c.erroLog;break;} }
            } catch (e) {
              err++; erro = e.message; console.warn('[VT] Lançamento interrompido:', p._chave, erro);
              break; // Não continuar se a proteção ou o POST falhar.
            }
            await pausaTrello(250);
          }
          try { await publicarFilaAposLote(dados); }
          catch(e) { err++; erro='Histórico pendente: '+e.message; console.warn('[VT]',erro); }
          try {
            showLoading('Etiquetando pedidos anteriores...');
            retro = await etiquetarAnteriores(criadosNovos);
          } catch { /* acessório */ }
        });
      } catch (e) { err++; erro = e.message; }
      showFeito(ok, err, jaExistem, retro, naoSel, erro, selecionados.length - tentados, pulados);
    });
    ui.appendChild(bEnviar);

    // ── v1.3: botão de paginação manual ──
    if (temProximaPagina()) {
      const bPag = mkBtn('📄 Próxima página →', { background: '#1a1a2a', border: '1px solid #3a3a6a', color: '#9a9aff' });
      bPag.addEventListener('click', () => { clicarProximaPagina(); });
      ui.appendChild(bPag);
    }

    const bFechar = mkBtn('Fechar', { background: 'transparent', border: '1px solid #2a2a2a', color: '#888' });
    bFechar.addEventListener('click', rm);
    ui.appendChild(bFechar);

    atualizarSel();
  }

  function showFeito(ok, err, ignorados, retro = 0, naoSel = 0, erro = '', naoProcessados = 0, bloqueados = 0) {
    const ui = criarUI();
    ui.appendChild(el('div', { color: cfg.ACCENT, fontWeight: 'bold', marginBottom: '12px' }, cfg.LABEL));
    const box = el('div', { padding: '14px', background: '#1a1a1a', borderRadius: '7px', textAlign: 'center', marginBottom: '14px' });
    box.appendChild(el('div', { color: '#34d399', fontSize: '15px', marginBottom: '6px' }, `✔ ${ok} card(s) criado(s)`));
    if (ignorados > 0) box.appendChild(el('div', { color: '#999', fontSize: '12px', marginBottom: '4px' }, `⏭ ${ignorados} já existiam`));
    if (naoSel > 0) box.appendChild(el('div', { color: '#999', fontSize: '12px', marginBottom: '4px' }, `⏸ ${naoSel} não selecionado(s)`));
    if (retro > 0) box.appendChild(el('div', { color: '#7ab8ff', fontSize: '12px', marginBottom: '4px' }, `🔁 ${retro} card(s) antigo(s) etiquetado(s)`));
    if (err) box.appendChild(el('div', { color: '#f87171' }, `✘ ${err} erro(s): ${erro}`));
    if (bloqueados > 0) box.appendChild(el('div', { color: '#ffaa00' }, `⏭ ${bloqueados} bloqueado(s) na conferência final`));
    if (naoProcessados > 0) box.appendChild(el('div', { color: '#ffaa00' }, `⚠ ${naoProcessados} venda(s) não processada(s); execute novamente após revisar.`));
    ui.appendChild(box);

    // ── v1.3: botão de próxima página no resultado ──
    if (temProximaPagina()) {
      const bPag = mkBtn('📄 Próxima página →', { background: '#1a1a2a', border: '1px solid #3a3a6a', color: '#9a9aff' });
      bPag.addEventListener('click', () => { clicarProximaPagina(); });
      ui.appendChild(bPag);
    }

    const b = mkBtn('Fechar', { background: 'transparent', border: '1px solid #2a2a2a', color: '#888' });
    b.addEventListener('click', rm);
    ui.appendChild(b);
  }

  // ─── Roda (manual) ────────────────────────────────────────────
  async function rodar() {
    const creds = getCreds();
    if (credsFaltando(creds)) {
      mostrarSetup(() => rodar());
      return;
    }

    // Validação: boards diferentes
    if (creds.BOARD_ID_ML === creds.BOARD_ID_SHOPEE) {
      showMsg('⚠️ Board IDs iguais!',
        `O Board ML e Shopee estão com o mesmo ID (${creds.BOARD_ID_ML}). Abra ⚙️ e corrija.`, '#f87171');
      return;
    }

    // v3.4: Shopee traduzida pelo navegador? Avisa antes de ler/criar qualquer coisa.
    if (PLATAFORMA === 'shopee' && !_ignorarTraducao) {
      const idioma = spInfoIdioma();
      if (idioma.traduzida) {
        console.warn('[VT] Shopee: página traduzida pelo navegador', idioma);
        showAvisoTraducao(idioma, () => { _ignorarTraducao = true; rodar(); });
        return;
      }
    }

    // Log da plataforma/board
    console.log(`[VT] Plataforma: ${PLATAFORMA} | Board: ${cfg.BOARD_ID}`);

    if (PLATAFORMA === 'ml') {
      showLoading('Expandindo pacotes...');
      await mlExpandirPacotes();
    }

    const pedidos = PLATAFORMA === 'ml' ? mlScrape() : spScrape();
    if (!pedidos.length) {
      showMsg('⚠ Nenhum pedido encontrado', 'Role a página para carregar todos os pedidos e tente novamente.');
      return;
    }

    showLoading('Verificando duplicados no Trello...');
    Promise.all([getDadosExistentes(), getListas()])
      .then(async ([dados, listas]) => {
        const { cardsPorCliente, origem, arquivados } = dados;
        logJaExistentes(pedidos, dados);
        lembrarPedidos(dados, pedidos);
        const novos = marcarMaisCompras(
          pedidos.filter(p => !encontrarChave(p, dados)),
          cardsPorCliente
        );

        if (PLATAFORMA === 'ml' && novos.length) {
          showLoading('Consultando nomes de exibição (ML)...');
          for (const p of novos) {
            try { await mlResolverNome(p); }
            catch (e) { p._erroNomeML = e.message; console.warn('[VT ML]', p._chave, e.message); }
            await new Promise(r => setTimeout(r, 250));
          }
        }

        // v3.4: as que já existem também vão pro preview (recolhidas e desmarcadas)
        const jaLista = pedidos
          .filter(p => encontrarChave(p, dados))
          .map(p => ({ ...p, _jaExiste: true, _origemCard: origem.get(encontrarChave(p, dados)) || '',
            _arquivado: arquivados.has(encontrarChave(p, dados)), _historicoLocal: dados.historicoLocal.has(encontrarChave(p, dados)), _idsExistentes: [...idsPedido(p, dados)] }));

        const jaExistem = pedidos.length - novos.length;
        if (!novos.length) { showTudoExiste(jaLista, listas, dados); return; }
        showPreview(novos, jaExistem, listas, jaLista, dados);
      })
      // Mostra o motivo real — antes era só "Erro ao consultar o Trello" e não
      // dava pra saber se era credencial, board errado ou parâmetro recusado.
      .catch(e => { console.error(e); rm(); alert(`Erro ao consultar o Trello.\n\n${e && e.message ? e.message : e}`); });
  }

  // ─── Auto-run ──────────────────────────────────────────────
  let _autoTimer = null;
  let _autoAbortado = false;       // cancela countdown de 5s
  let _autoParar = false;
  let _autoBusy = false;
  let _autoCountdown = null;
  let _autoInicio = null;          // para após terminar execução atual

  // v3.0 — TRAVA DE SESSÃO.
  // O automático não liga sozinho ao abrir o navegador: alguém precisa clicar
  // em ▶ nesta aba. A marca vive no sessionStorage, então fechar o navegador
  // (ou abrir outra aba) volta ao estado desarmado. Isso evita o caso ruim de
  // uma máquina esquecida ligada criando card sozinha no dia seguinte — e faz
  // o ⏹ Parar ser definitivo: depois dele, F5 não ressuscita o robô.
  const CHAVE_ARMADO = `vt_auto_armado_${PLATAFORMA}`;

  function autoArmado() {
    try { return sessionStorage.getItem(CHAVE_ARMADO) === '1'; }
    catch { return false; }
  }

  function armarAuto(ligado) {
    try {
      if (ligado) sessionStorage.setItem(CHAVE_ARMADO, '1');
      else sessionStorage.removeItem(CHAVE_ARMADO);
    } catch { /* navegador bloqueando storage: segue desarmado */ }
    atualizarBtnControle();
  }

  function logAuto(msg) {
    console.log(`[VT Auto] ${msg}`);
  }

  async function processarPagina(listaId) {
    return comTravaQuadro(boardId => processarPaginaComTrava(listaId, boardId));
  }

  async function processarPaginaComTrava(listaId, boardId) {
    // v3.4: sem ninguém olhando o preview, uma página traduzida criaria cards com
    // datas/textos errados. Aqui o automático para e mostra o aviso.
    if (PLATAFORMA === 'shopee' && !_ignorarTraducao) {
      const idioma = spInfoIdioma();
      if (idioma.traduzida) {
        logAuto(`Página da Shopee traduzida pelo navegador (idioma: ${idioma.lang}). Nada foi criado; parando o automático.`);
        showMsg('⚠️ Página traduzida',
          'O navegador está traduzindo a página da Shopee, e as datas podem sair erradas. Nada foi criado. ' +
          'Clique no ícone de tradução na barra de endereço → "Mostrar original", recarregue e clique em ▶ de novo.', '#ffaa00');
        pararAuto();
        return;
      }
    }
    if (PLATAFORMA === 'ml') await mlExpandirPacotes();
    const pedidos = PLATAFORMA === 'ml' ? mlScrape() : spScrape();
    if (pedidos.length === 0 && !filaLog(boardId).length) {
      logAuto(`Pág ${getPaginaAtual() || '?'}: nenhum pedido.`);
      return;
    }
    const dados = await getDadosExistentes(boardId);
    await prepararLog(dados);
    const { cardsPorCliente } = dados;
    logJaExistentes(pedidos, dados);
    lembrarPedidos(dados, pedidos);
    const novos = marcarMaisCompras(
      pedidos.filter(p => !encontrarChave(p, dados)),
      cardsPorCliente
    );
    // v3.0: antes, falha de criação era engolida em silêncio. No automático
    // isso é perigoso — uma configuração errada erra em lote parecendo que
    // funcionou. Agora conta, registra o motivo e mostra no indicador.
    let ok = 0, erros = 0, pulados = 0, ultimoErro = '';
    const criadosNovos = [];
    for (const p of novos) {
      if(_autoParar||!autoArmado())break;
      try {
        const c = await criarCard(p, listaId, dados);
        if (c.ignorado) pulados++;
        else if (c.id) { ok++; criadosNovos.push(p); if(c.erroLog){erros++;ultimoErro='Venda criada; log pendente: '+c.erroLog;break;} }
      } catch (e) {
        erros++;
        ultimoErro = (e && e.message) ? e.message : String(e);
        break;
      }
      await pausaTrello(250);
    }
    try { await publicarFilaAposLote(dados); }
    catch(e) { erros++; ultimoErro='Histórico pendente: '+e.message; }
    let retro = 0;
    try { retro = await etiquetarAnteriores(criadosNovos); } catch { /* acessório */ }
    logAuto(`${ok} criados, ${erros} com erro, ${pedidos.length - novos.length + pulados} já existiam/ignorados${retro ? `, ${retro} antigo(s) etiquetado(s)` : ''}.`);
    if (erros) {
      logAuto('Último erro: ' + ultimoErro);
      if(/HTTP 429/.test(ultimoErro)&&autoArmado()&&!_autoParar)throw Error(ultimoErro);
      pararAuto();
      atualizarIndicador(`⚠️ ${ok} ok · lançamento interrompido`);
      showMsg('⚠️ Lançamento interrompido', ultimoErro + ' — confira o Trello antes de rearmar.', '#f87171');
    } else {
      atualizarIndicador(`✔ ${ok} criado(s) · ${pulados} bloqueado(s)`);
    }
  }

  async function rodarAutomatico() {
    if(_autoBusy||_autoParar||!autoArmado())return;
    _autoBusy=true;atualizarBtnControle();
    try{await rodarAutomaticoInterno();}finally{_autoBusy=false;atualizarBtnControle();}
  }
  async function rodarAutomaticoInterno() {
    const creds = getCreds();
    if (credsFaltando(creds)) { pararAuto();logAuto('Credenciais faltando.'); return; }

    // Safety: boards iguais = config errada
    if (creds.BOARD_ID_ML === creds.BOARD_ID_SHOPEE) {
      logAuto('ERRO: Board ML e Shopee com mesmo ID! Auto-run pausado.');
      pararAuto();atualizarIndicador('⚠️ Boards iguais');
      return;
    }

    // Resolver lista
    let listaId = creds.ULTIMA_LISTA;
    if (creds.AUTO_LISTA_NOME) {
      try {
        const res = await fetch(
          `https://api.trello.com/1/boards/${cfg.BOARD_ID}/lists?key=${creds.API_KEY}&token=${creds.API_TOKEN}`
        );
        if(!res.ok)throw Error('HTTP '+res.status);
        const listas = await res.json();
        const matches = listas.filter(l => !listaTecnica(l) && !l.closed && l.name === creds.AUTO_LISTA_NOME);
        const match=matches.length===1?matches[0]:null;
        if (match) { listaId = match.id; logAuto(`Lista: "${match.name}"`); }
        else { listaId='';logAuto(`Lista "${creds.AUTO_LISTA_NOME}" não encontrada.`); }
      } catch (e) { listaId='';logAuto('Erro listas: ' + e.message); if(/HTTP 429/.test(e.message)){agendarProximoAuto(60);return;} }
    }
    if (!listaId) {
      logAuto('Nenhuma lista configurada. Abra ⚙️.');
      pararAuto();
      atualizarIndicador('⚠️ Configure lista');
      return;
    }

    if(_autoParar||!autoArmado())return;
    atualizarIndicador('🔄 Executando...');
    logAuto(`Plataforma: ${PLATAFORMA} | Board: ${cfg.BOARD_ID}`);

    try {
      // Verificar se a página tem conteúdo (não está com erro)
      if (!paginaTemConteudo()) {
        logAuto('Página sem conteúdo (possível erro). Recarregando...');
        atualizarIndicador('⚠️ Recarregando...');
        agendarProximoAuto(60);
        return;
      }

      // v3.0: o automático processa apenas a página aberta. A varredura que
      // andava sozinha pelas páginas foi removida — ela dependia das classes
      // de paginação do Mercado Livre, nunca funcionou na Shopee, e navegar
      // sozinho é justamente o que torna um erro difícil de perceber.
      // Para outras páginas, use o botão "Próxima página" e rode de novo.
      logAuto('Processando a página aberta...');
      atualizarIndicador('🔄 Processando...');
      await processarPagina(listaId);

      if (_autoParar) {
        logAuto('Parado pelo usuário.');
        atualizarIndicador('⏸ Pausado');
        atualizarBtnControle();
        return;
      }

      agendarProximoAuto();

    } catch (e) {
      logAuto('Erro: ' + e.message);
      if(/HTTP 429/.test(e.message)&&autoArmado()&&!_autoParar){agendarProximoAuto(60);return;}
      pararAuto();
      atualizarIndicador('❌ Lançamento interrompido');
      showMsg('⚠️ Lançamento interrompido', e.message, '#f87171');
    }
  }

  function agendarProximoAuto(minimo=0) {
    if (_autoParar||!autoArmado()) {
      logAuto('Parado. Não vai agendar.');
      atualizarIndicador('⏸ Pausado');
      atualizarBtnControle();
      return;
    }
    const seg = Math.max(minimo,parseInt(getCreds().AUTO_INTERVALO)||0);
    if (seg <= 0) return;
    if(_autoTimer)clearTimeout(_autoTimer);
    const label = seg >= 60 ? `${Math.round(seg/60)}min` : `${seg}s`;
    logAuto(`Próxima execução em ${label}.`);
    atualizarIndicador(`⏰ ${label}`);
    _autoTimer = setTimeout(() => {
      _autoTimer=null;
      if(_autoParar||!autoArmado())return;
      logAuto('Recarregando página...');
      location.reload();
    }, seg * 1000);
  }

  function pararAuto() {
    _autoParar = true;_autoAbortado=true;
    if(_autoInicio){clearTimeout(_autoInicio);_autoInicio=null;}
    if(_autoCountdown){clearInterval(_autoCountdown);_autoCountdown=null;}
    document.getElementById('__vt_auto_aviso__')?.remove();
    if (_autoTimer) { clearTimeout(_autoTimer); _autoTimer = null; }
    armarAuto(false); // desarma a sessão: F5 depois disso não religa sozinho
    logAuto('Stop solicitado. Vai parar após terminar.');
    atualizarIndicador(_autoBusy?'⏳ Pausando...':'⏸ Pausado');
    atualizarBtnControle();
  }

  function desativarAuto() {
    pararAuto();
    _autoAbortado = true;
    if (_autoTimer) { clearTimeout(_autoTimer); _autoTimer = null; }
    GM_setValue(`AUTO_INTERVALO_${PLATAFORMA}`, '0');
    armarAuto(false);
    logAuto('Auto-run desativado.');
    atualizarIndicador('');
    const ind = document.getElementById(BTN_ID + '_auto');
    if (ind) ind.style.display = 'none';
    atualizarBtnControle();
  }

  function atualizarBtnControle() {
    const autoAtivo = (parseInt(getCreds().AUTO_INTERVALO) || 0) > 0;
    const armado = autoArmado();
    const btnPlay = document.getElementById(BTN_ID + '_play');
    const btnStop = document.getElementById(BTN_ID + '_stop');
    const btnOff  = document.getElementById(BTN_ID + '_off');
    // ▶ enquanto desarmado, ⏹ enquanto rodando, 🔴 sempre que houver intervalo
    if (btnPlay) {btnPlay.style.display = !armado?'block':'none';btnPlay.disabled=_autoBusy;}
    if (btnStop) btnStop.style.display = (armado && !_autoParar) ? 'block' : 'none';
    if (btnOff)  btnOff.style.display  = autoAtivo ? 'block' : 'none';
  }

  function iniciarAutoRun() {
    if(_autoBusy||_autoCountdown||_autoParar||!autoArmado())return;
    const seg = parseInt(getCreds().AUTO_INTERVALO) || 0;
    if (seg <= 0) return;
    const label = seg >= 60 ? `${Math.round(seg/60)}min` : `${seg}s`;

    logAuto(`Auto-run ativo: a cada ${label}.`);

    // Mostra aviso com opção de cancelar antes de executar
    // v3.0: o aviso era position:fixed em bottom:60px e caía exatamente em cima
    // do indicador. Agora ele entra na MESMA coluna flex dos botões, então o
    // próprio layout resolve o empilhamento — sem número mágico de posição.
    const aviso = document.createElement('div');
    aviso.id = '__vt_auto_aviso__';
    Object.assign(aviso.style, {
      background: '#1a1a2a', border: '1px solid #3a3a6a', borderRadius: '10px',
      padding: '10px 16px', fontFamily: 'monospace', fontSize: '12px',
      color: '#9a9aff', display: 'flex', alignItems: 'center', gap: '10px',
      boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
    });

    let countdown = 5;
    const txt = document.createElement('span');
    txt.textContent = `🤖 Auto-executando em ${countdown}s...`;
    aviso.appendChild(txt);

    const btnCancel = document.createElement('button');
    btnCancel.textContent = '✕';
    Object.assign(btnCancel.style, {
      background: 'transparent', border: '1px solid #555', borderRadius: '4px',
      color: '#aaa', cursor: 'pointer', padding: '2px 8px', fontFamily: 'monospace', fontSize: '12px',
    });
    btnCancel.addEventListener('click', () => {
      pararAuto();
      aviso.remove();
      atualizarIndicador('⏸ Pausado');
      logAuto('Auto-run cancelado pelo usuário.');
    });
    aviso.appendChild(btnCancel);
    const coluna = document.getElementById(BTN_ID + '_wrap');
    if (coluna) {
      coluna.prepend(aviso); // vai para o topo da coluna, acima do indicador
    } else {
      // Sem a coluna (botão ainda não montado), volta ao modo flutuante — mas
      // alto o bastante para não cobrir a barra de botões.
      Object.assign(aviso.style, {
        position: 'fixed', bottom: '110px', left: '20px', zIndex: '99998',
      });
      document.body.appendChild(aviso);
    }

    const iv = _autoCountdown=setInterval(() => {
      countdown--;
      if (_autoAbortado||_autoParar||!autoArmado()) { clearInterval(iv);_autoCountdown=null; aviso.remove(); return; }
      if (countdown <= 0) {
        clearInterval(iv);_autoCountdown=null;
        aviso.remove();
        rodarAutomatico();
      } else {
        txt.textContent = `🤖 Auto-executando em ${countdown}s...`;
      }
    }, 1000);
  }

  // ─── Indicador auto-run (v1.3) ───────────────────────────────
  function atualizarIndicador(texto) {
    const ind = document.getElementById(BTN_ID + '_auto');
    if (ind) ind.textContent = texto;
  }

  function atualizarBotaoAuto() {
    const seg = parseInt(getCreds().AUTO_INTERVALO) || 0;
    const ind = document.getElementById(BTN_ID + '_auto');
    if (ind) {
      const label = seg >= 60 ? `⏰ ${Math.round(seg/60)}min` : `⏰ ${seg}s`;
      ind.textContent = seg > 0 ? label : '';
      ind.style.display = seg > 0 ? 'block' : 'none';
    }
  }

  // ─── Botão ────────────────────────────────────────────────────
  function adicionarBotao() {
    if (document.getElementById(BTN_ID)) return;

    const wrap = document.createElement('div');
    wrap.id = BTN_ID + '_wrap';
    Object.assign(wrap.style, {
      position: 'fixed', bottom: '20px', left: '20px', zIndex: '99999',
      display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px',
    });

    // Indicador de auto-run (em cima dos botões)
    const autoInd = document.createElement('div');
    autoInd.id = BTN_ID + '_auto';
    const _seg = parseInt(getCreds().AUTO_INTERVALO) || 0;
    const _lbl = _seg >= 60 ? `⏰ ${Math.round(_seg/60)}min` : `⏰ ${_seg}s`;
    autoInd.textContent = _seg > 0 ? _lbl : '';
    Object.assign(autoInd.style, {
      fontSize: '10px', color: '#9a9aff', fontFamily: 'monospace',
      background: '#1a1a2a', borderRadius: '6px', padding: '3px 8px',
      display: _seg > 0 ? 'inline-block' : 'none',
    });
    wrap.appendChild(autoInd);
    const histBtn=el('button',{fontSize:'10px',color:'#999',fontFamily:'monospace',
      background:'#1a1a2a',border:'1px solid #444',borderRadius:'6px',padding:'4px 8px',cursor:'pointer'},'↻ Histórico: sincronizar');
    histBtn.id=BTN_ID+'_hist';
    histBtn.title='Sincronizar histórico compartilhado agora (não cria vendas)';
    histBtn.addEventListener('click',()=>iniciarSincronizacaoFundo(true));
    wrap.appendChild(histBtn);

    // Linha de botões
    const row = el('div', { display: 'flex', boxShadow: '0 4px 20px rgba(0,0,0,0.3)', borderRadius: '10px' });

    const btn = document.createElement('button');
    btn.id = BTN_ID;
    btn.textContent = `📋 ${cfg.LABEL}`;
    Object.assign(btn.style, {
      background: cfg.BTN_COR, color: cfg.BTN_TEXTO_COR,
      border: 'none', borderRadius: '10px 0 0 10px', padding: '12px 18px',
      fontFamily: 'monospace', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer',
    });
    btn.addEventListener('click', rodar);
    row.appendChild(btn);

    const btnCfg = document.createElement('button');
    btnCfg.id = BTN_ID + '_cfg';
    btnCfg.textContent = '⚙️';
    Object.assign(btnCfg.style, {
      background: '#333', color: '#fff',
      border: 'none', borderLeft: '1px solid #555',
      borderRadius: '0', padding: '12px 10px',
      fontFamily: 'monospace', fontSize: '13px', cursor: 'pointer',
    });
    btnCfg.addEventListener('click', () => mostrarSetup(null));
    row.appendChild(btnCfg);

    // Controles do automático. Só aparecem se houver intervalo configurado.
    // ▶ Armar: o automático só passa a rodar depois deste clique, e só nesta aba.
    const autoAtivo = (parseInt(getCreds().AUTO_INTERVALO) || 0) > 0;
    // Play permanece visível mesmo quando o intervalo estava desligado.

    const btnPlay = document.createElement('button');
    btnPlay.id = BTN_ID + '_play';
    btnPlay.textContent = '▶';
    btnPlay.title = 'Iniciar o automático nesta aba';
    Object.assign(btnPlay.style, {
      background: '#1a2a1a', color: '#6bbe8c',
      border: 'none', borderLeft: '1px solid #555',
      borderRadius: '0', padding: '12px 10px',
      fontFamily: 'monospace', fontSize: '13px', cursor: 'pointer',
      display: !autoArmado() ? 'block' : 'none',
    });
    btnPlay.addEventListener('click', () => {
      if(_autoBusy||autoArmado())return;
      if(credsFaltando(getCreds())||(!getCreds().AUTO_LISTA_NOME&&!getCreds().ULTIMA_LISTA)){mostrarSetup(null);return;}
      if(!(parseInt(getCreds().AUTO_INTERVALO)>0))GM_setValue(`AUTO_INTERVALO_${PLATAFORMA}`,'300');
      _autoParar = false;
      _autoAbortado = false;
      atualizarBotaoAuto();
      armarAuto(true);
      logAuto('Automático armado nesta aba.');
      iniciarAutoRun();
    });
    row.appendChild(btnPlay);

    const btnStop = document.createElement('button');
    btnStop.id = BTN_ID + '_stop';
    btnStop.textContent = '⏸';
    btnStop.title = 'Pausar após a venda em andamento';
    Object.assign(btnStop.style, {
      background: '#2a2a1a', color: '#f9a825',
      border: 'none', borderLeft: '1px solid #555',
      borderRadius: '0', padding: '12px 10px',
      fontFamily: 'monospace', fontSize: '13px', cursor: 'pointer',
      display: (autoAtivo && autoArmado()) ? 'block' : 'none',
    });
    btnStop.addEventListener('click', () => pararAuto());
    row.appendChild(btnStop);

    // Botão 🔴 Desativar (desliga auto-run na config)
    const btnOff = document.createElement('button');
    btnOff.id = BTN_ID + '_off';
    btnOff.textContent = '🔴';
    btnOff.title = 'Desativar auto-run';
    Object.assign(btnOff.style, {
      background: '#2a1a1a', color: '#f87171',
      border: 'none', borderLeft: '1px solid #555',
      borderRadius: '0 10px 10px 0', padding: '12px 10px',
      fontFamily: 'monospace', fontSize: '13px', cursor: 'pointer',
      display: autoAtivo ? 'block' : 'none',
    });
    btnOff.addEventListener('click', () => desativarAuto());
    row.appendChild(btnOff);

    wrap.appendChild(row);

    document.body.appendChild(wrap);
    atualizarBtnControle();
  }

  function init() {
    console.log(`[VT] Iniciado: ${PLATAFORMA.toUpperCase()} → Board: ${cfg.BOARD_ID || '(não configurado)'}`);
    adicionarBotao();
    new MutationObserver(() => adicionarBotao()).observe(document.body, { childList: true, subtree: false });
    if(getCreds().HIST_AUTO !== false) iniciarSincronizacaoFundo();

    // ── Auto-run na inicialização ──
    // v3.0: só continua se alguém tiver armado com ▶ nesta aba. Abrir o
    // navegador não é suficiente — é isso que impede a máquina esquecida
    // ligada de sair sincronizando sozinha.
    const seg = parseInt(getCreds().AUTO_INTERVALO) || 0;
    if (seg > 0 && !credsFaltando(getCreds())) {
      if (autoArmado()) {
        _autoInicio=setTimeout(() => {_autoInicio=null;iniciarAutoRun();},3000);
      } else {
        logAuto('Automático configurado, mas desarmado. Clique em ▶ para iniciar.');
        atualizarIndicador('▶ parado');
      }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

})();

