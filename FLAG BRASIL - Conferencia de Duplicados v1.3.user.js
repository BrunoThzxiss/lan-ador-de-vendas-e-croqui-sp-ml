// ==UserScript==
// @name         FLAG BRASIL - Conferência de Duplicados
// @namespace    flagbrasil.trello.duplicados
// @version      1.3.0
// @description  Rastreamento por ID do pedido, período e arquivamento individual no Trello.
// @match        https://trello.com/*
// @grant        GM_xmlhttpRequest
// @connect      api.trello.com
// @run-at       document-idle
// ==/UserScript==

(() => {
    "use strict";

    const TECH = "VT - HISTORICO AUTOMACAO (NAO MOVER)";
    const LIMIT = 1000;
    const FIELDS = "id,name,desc,closed,idList,shortLink";
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    // Períodos pela data de criação dos cartões, no fuso local do navegador.
    function rangeFor(mode, from, to, now = new Date()) {
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const start = new Date(today);
        let end = new Date(today);
        end.setDate(end.getDate() + 1);
        const parse = s => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) throw Error("Escolha as duas datas.");
            const [y,m,d] = s.split("-").map(Number);
            const date = new Date(y, m-1, d);
            if (date.getFullYear() !== y || date.getMonth() !== m-1 || date.getDate() !== d) {
                throw Error("Data inválida.");
            }
            return date;
        };
        if (mode === "week") start.setDate(start.getDate() - ((start.getDay()+6)%7));
        else if (mode === "month") start.setDate(1);
        else if (mode === "custom") {
            start.setTime(parse(from).getTime());
            end = parse(to);
            end.setDate(end.getDate()+1);
        } else if (mode === "all") {
            start.setTime(Date.UTC(2000,0,1));
        } else if (mode !== "today") throw Error("Período inválido.");
        if (start >= end) throw Error("A data inicial deve ser anterior ou igual à final.");
        return {lo:+start, hi:+end};
    }

    function created(card) {
        if (!/^[a-f0-9]{24}$/i.test(card?.id || "")) throw Error("ID de cartão inválido.");
        return parseInt(card.id.slice(0,8),16)*1000;
    }

    function orderId(desc) {
        const ids = new Set();
        const text = String(desc || "").replace(/\*\*/g, "");
        const re = /^[ \t]*(?:ID[ \t]+(?:do[ \t]+pedido|da[ \t]+compra)|pedido)[ \t]*:[ \t]*#?[ \t]*([A-Z0-9]{10,30})(?=$|[\s\\])/gim;
        for (const m of text.matchAll(re)) ids.add(m[1].toUpperCase());
        // Não inferir por nome, SKU, número de envio ou texto solto.
        return ids.size === 1 ? [...ids][0] : null;
    }

    function groupCards(cards, lists) {
        const groups = new Map();
        let skipped = 0;
        for (const c of cards.values()) {
            if (lists.get(c.idList)?.name === TECH) continue;
            const pedido = orderId(c.desc);
            if (!pedido) { skipped++; continue; }
            if (!groups.has(pedido)) groups.set(pedido,[]);
            groups.get(pedido).push({...c,pedido});
        }
        for (const [key,g] of groups) {
            if (g.length < 2) groups.delete(key);
            else g.sort((a,b)=>created(b)-created(a)||b.id.localeCompare(a.id));
        }
        return {groups,skipped};
    }

    // A API limita lotes; dividir janelas saturadas e deduplicar pela ID real.
    // Datas sobrepostas em 1s e filtro local evitam perda na fronteira.
    async function scanCards(request, board, range, progress, cancelled) {
        const cards = new Map();
        let pages = 0;
        let pathStyle = false;
        const base = "boards/"+encodeURIComponent(board)+"/cards";
        async function walk(lo,hi) {
            if (cancelled()) throw Error("Consulta cancelada.");
            if (++pages > 2000) throw Error("Limite de páginas atingido; revise um período menor.");
            const q = {
                fields:FIELDS, limit:String(LIMIT),
                since:new Date(lo-1000).toISOString(),
                before:new Date(hi+1000).toISOString()
            };
            let rows;
            try { rows = await request(base+(pathStyle?"/all":""), pathStyle?q:{...q,filter:"all"}); }
            catch(e) {
                if (pathStyle || ![400,404,405].includes(e.status)) throw e;
                pathStyle = true;
                rows = await request(base+"/all",q);
            }
            if (!Array.isArray(rows) || new Set(rows.map(c=>c?.id)).size !== rows.length)
                throw Error("Resposta inválida ou repetida do Trello.");
            for (const c of rows) {
                const t = created(c);
                if (typeof c.name!=="string" || typeof c.desc!=="string" ||
                    typeof c.closed!=="boolean" || typeof c.idList!=="string")
                    throw Error("Resposta incompleta do Trello.");
                if (t<lo-1000 || t>hi+1000) throw Error("Trello ignorou o intervalo; consulta interrompida.");
                if (t>=lo && t<hi) cards.set(c.id,c);
            }
            progress(cards.size,pages);
            if (rows.length<LIMIT) return;
            const mid = Math.floor((lo+hi)/2000)*1000;
            if (mid<=lo || mid>=hi || hi-lo<=2000)
                throw Error("Janela saturada sem paginação segura; resultado incompleto.");
            await walk(lo,mid);
            await walk(mid,hi);
        }
        await walk(range.lo,range.hi);
        if (cancelled()) throw Error("Consulta cancelada.");
        return cards;
    }

    function visibleGroups(groups, showArchived, ignored, resolved) {
        const out = [];
        for (const [id,items] of groups) {
            if (ignored.has(id)||resolved.has(id)) continue;
            const active = items.filter(c=>!c.closed);
            if (showArchived ? items.length>=2 : active.length>=2)
                out.push([id,showArchived?items:active,active.length]);
        }
        return out.sort((a,b)=>created(b[1][0])-created(a[1][0]));
    }

    // Validação em tempo real apenas ao clicar, não em toda a varredura.
    // Mantém outro cartão ativo do mesmo pedido e quadro antes de arquivar.
    async function archiveOne(request, target, group, boardId) {
        const read = c => request("cards/"+encodeURIComponent(c.id), {
            fields:"id,idBoard,idList,name,desc,closed"
        });
        const refresh = async c => {
            const live = await read(c);
            if (live?.id!==c.id || live.idBoard!==boardId ||
                orderId(live.desc)!==target.pedido || typeof live.closed!=="boolean")
                throw Error("Cartão ou pedido mudou. Faça nova rastreabilidade.");
            c.closed=live.closed;
            return live;
        };
        if (target.closed) return false;
        const current=await refresh(target);
        if (current.closed) return false;
        let other=false;
        for (const c of group) {
            if (c.id===target.id || c.closed) continue;
            const live=await refresh(c);
            if (!live.closed) { other=true; break; }
        }
        if (!other) throw Error("Nenhum outro cartão ativo confirmado. Arquivamento bloqueado.");
        const response=await request("cards/"+encodeURIComponent(target.id),{closed:"true"},"PUT");
        if (response?.id!==target.id || response.closed!==true)
            throw Error("Arquivamento não confirmado; atualize a revisão antes de tentar novamente.");
        target.closed=true;
        return true;
    }

    // UI e credenciais da sessão. Nada é enviado a serviços de terceiros.
    const boardRoute = () => location.pathname.match(/^\/b\/([A-Za-z0-9]+)/)?.[1] || "";
    const old = document.getElementById("vt-duplicados-v130");
    if (old) return;
    document.getElementById("vt-painel-duplicados")?.remove();
    const host=document.createElement("div");
    host.id="vt-duplicados-v130";
    document.body.append(host);
    const root=host.attachShadow({mode:"open"});
    const style=document.createElement("style");
    style.textContent=`
        :host{all:initial;font:13px Arial,sans-serif;color:#f2f2f2}
        *{box-sizing:border-box} button,input,select{font:inherit}
        button{border:0;border-radius:6px;background:#424242;color:white;padding:8px 11px;cursor:pointer;font-weight:600}
        button:disabled{opacity:.55;cursor:not-allowed} button.primary{background:#2563eb} button.danger{background:#b91c1c}
        #launch{position:fixed;right:18px;bottom:22px;z-index:2147483647;background:#222;border:1px solid #666;box-shadow:0 4px 16px #0007}
        #panel{position:fixed;right:18px;top:65px;width:510px;max-width:94vw;max-height:85vh;z-index:2147483647;background:#191919;border:1px solid #555;border-radius:12px;box-shadow:0 8px 35px #0008;display:flex;flex-direction:column;overflow:hidden}
        #panel[hidden],#launch[hidden],[hidden]{display:none!important} header{padding:14px 14px 10px;display:flex;justify-content:space-between;align-items:center}
        h2{font-size:16px;margin:0} #controls{padding:0 14px 12px;border-bottom:1px solid #444;display:grid;gap:8px}
        .row{display:flex;gap:7px;align-items:center;flex-wrap:wrap} .row>*{min-width:0}
        input,select{background:#292929;border:1px solid #555;border-radius:5px;padding:8px;color:white;min-width:0}
        select{flex:1} input[type=date]{flex:1;color-scheme:dark} input[type=password],input[type=text]{width:100%}
        label{font-weight:500} #status{color:#93c5fd;white-space:pre-wrap;overflow-wrap:anywhere} #summary{color:#86efac}
        #results{overflow:auto;min-height:0;padding:10px 14px 14px} .group{background:#252525;border:1px solid #444;border-radius:8px;padding:11px;margin:0 0 10px}
        .order{font-weight:bold;color:#fbbf24;overflow-wrap:anywhere} .card{background:#333;border-radius:5px;padding:9px;margin:8px 0;border-left:4px solid #22c55e;overflow-wrap:anywhere}
        .card.closed{border-left-color:#777;color:#aaa} .small{font-size:11px;color:#bcbcbc;margin:4px 0 6px} .note{font-size:11px;color:#bcbcbc;line-height:1.4}
    `;
    root.append(style);
    const E=(tag,text="",cls="")=>{
        const e=document.createElement(tag);e.textContent=text;
        if(cls)e.className=cls;return e;
    };
    const B=(text,fn,cls="")=>{const b=E("button",text,cls);b.type="button";b.onclick=fn;return b;};
    const launch=B("🔎 Conferir duplicados",()=>{panel.hidden=false;launch.hidden=true;});
    launch.id="launch";
    const panel=E("section");panel.id="panel";panel.hidden=true;
    const head=E("header");
    const close=B("Minimizar",()=>{panel.hidden=true;launch.hidden=false;});
    head.append(E("h2","DUPLICADOS — FLAG BRASIL"),close);
    const controls=E("div");controls.id="controls";
    const credentials=E("details");
    credentials.append(E("summary","Conexão Trello (API Key e Token)"));
    const keyInput=E("input");keyInput.type="password";keyInput.placeholder="API Key";keyInput.autocomplete="off";
    const tokenInput=E("input");tokenInput.type="password";tokenInput.placeholder="Token com leitura e escrita";tokenInput.autocomplete="off";
    credentials.append(keyInput,tokenInput,E("div","Credenciais apenas em memória nesta aba, nunca no arquivo ou armazenamento.","note"));
    const select=E("select");
    select.setAttribute("aria-label","Período");
    for(const [value,label] of [["today","Hoje"],["week","Esta semana"],["month","Este mês"],["custom","Personalizado"],["all","Quadro inteiro"]]){
        const opt=E("option",label);opt.value=value;select.append(opt);
    }
    select.value="month";
    const dates=E("div","","row");dates.hidden=true;
    const startInput=E("input");startInput.type="date";startInput.setAttribute("aria-label","Data inicial");
    const endInput=E("input");endInput.type="date";endInput.setAttribute("aria-label","Data final");
    dates.append(E("span","De"),startInput,E("span","até"),endInput);
    const row=E("div","","row");
    const search=B("Rastrear duplicados",startScan,"primary");
    const cancel=B("Cancelar busca",()=>{cancelled=true;status.textContent="Cancelando…";});
    cancel.disabled=true;
    row.append(select,search,cancel);
    const options=E("label","","row");
    const archivedToggle=E("input");archivedToggle.type="checkbox";
    options.append(archivedToggle,document.createTextNode("Mostrar também grupos com cartões arquivados"));
    const status=E("div","Abra um quadro e escolha o período.");status.id="status";
    const summary=E("div");summary.id="summary";
    const results=E("div");results.id="results";
    controls.append(credentials,row,dates,options,E("div","Período pela criação do cartão. Semana começa na segunda. Compare pelo ID da compra, não pelo nome.","note"),status,summary);
    panel.append(head,controls,results);root.append(launch,panel);
    credentials.open=true;

    let credentialsInMemory=null, busy=false, scanning=false, cancelled=false;
    let groups=new Map(), lists=new Map(), ignored=new Set(), resolved=new Set();
    let scannedBoard="", scannedRoute="", total=0, skipped=0, archivedNow=0, complete=false;
    let requestAfter=0;
    function invalidateSelection(){
        if(!complete)return;
        complete=false;groups=new Map();results.replaceChildren();summary.textContent="";
        status.textContent="Período alterado. Clique em Rastrear duplicados.";
    }
    select.onchange=()=>{dates.hidden=select.value!=="custom";invalidateSelection();};
    startInput.onchange=endInput.onchange=invalidateSelection;
    archivedToggle.onchange=render;

    function setBusy(value, scan=false){
        busy=value;scanning=value&&scan;
        search.disabled=value;cancel.disabled=!scanning;
        select.disabled=value;startInput.disabled=value;endInput.disabled=value;
        archivedToggle.disabled=value;keyInput.disabled=value;tokenInput.disabled=value;
        for(const b of results.querySelectorAll("button"))b.disabled=value;
    }
    function getCredentials(){
        const key=keyInput.value.trim(),token=tokenInput.value.trim();
        if(!key||!token||/["\r\n]/.test(key+token)){credentials.open=true;throw Error("Informe a API Key e um Token válidos.");}
        return {key,token};
    }

    // Chamadas sequenciais, no máximo ~2,5/s neste script; 429 com espera
    // progressiva em GET. PUT nunca é repetido automaticamente.
    async function request(path,params={},method="GET"){
        for(let attempt=0;;attempt++){
            if(scanning&&cancelled)throw Error("Consulta cancelada.");
            await sleep(Math.max(0,requestAfter-Date.now()));
            if(scanning&&cancelled)throw Error("Consulta cancelada.");
            requestAfter=Date.now()+400;
            const r=await new Promise((resolve,reject)=>{
                GM_xmlhttpRequest({
                    method,url:"https://api.trello.com/1/"+path+"?"+new URLSearchParams(params),
                    headers:{Authorization:`OAuth oauth_consumer_key="${credentialsInMemory.key}", oauth_token="${credentialsInMemory.token}"`},
                    anonymous:true,timeout:45000,
                    onload:resolve,onerror:()=>reject(Error("Falha de conexão com Trello.")),
                    ontimeout:()=>reject(Error("Tempo limite de Trello atingido."))
                });
            });
            if(r.status===429&&method==="GET"&&attempt<3){
                const retry=String(r.responseHeaders||"").match(/^retry-after:\s*(.+)$/im)?.[1]?.trim();
                const seconds=Number(retry);
                const headerWait=retry?(Number.isFinite(seconds)?seconds*1000:Date.parse(retry)-Date.now()):0;
                const wait=Math.max(12000*2**attempt,Number.isFinite(headerWait)?headerWait:0);
                status.textContent="Trello limitou as consultas (429). Aguardando "+Math.ceil(wait/1000)+"s…";
                const until=Date.now()+wait;
                while(Date.now()<until){
                    if(scanning&&cancelled)throw Error("Consulta cancelada.");
                    await sleep(Math.min(250,until-Date.now()));
                }
                continue;
            }
            if(r.status<200||r.status>=300){
                const e=Error("HTTP "+r.status+(r.status===429?" — aguarde antes de tentar novamente.":r.status===403?" — confira a permissão do token e do quadro.":""));
                e.status=r.status;throw e;
            }
            try{return JSON.parse(r.responseText);}catch{throw Error("Resposta inválida do Trello.");}
        }
    }

    async function startScan(){
        if(busy)return;
        const route=boardRoute();
        if(!route){status.textContent="Abra a página principal do quadro (/b/…).";return;}
        let range;
        try{
            range=rangeFor(select.value,startInput.value,endInput.value);
            credentialsInMemory=getCredentials();
        }catch(e){status.textContent=e.message;return;}
        complete=false;groups=new Map();ignored=new Set();resolved=new Set();
        total=skipped=archivedNow=0;cancelled=false;results.replaceChildren();summary.textContent="";
        setBusy(true,true);credentials.open=false;
        status.textContent="Consultando quadro…";
        try{
            const board=await request("boards/"+encodeURIComponent(route),{fields:"id,name"});
            if(!/^[a-f0-9]{24}$/i.test(board?.id||""))throw Error("Quadro inválido.");
            const rows=await request("boards/"+board.id+"/lists",{filter:"all",fields:"id,name"});
            if(!Array.isArray(rows)||rows.some(l=>!l?.id||typeof l.name!=="string"))throw Error("Listas inválidas.");
            lists=new Map(rows.map(l=>[l.id,l]));
            const cards=await scanCards(request,board.id,range,(n,p)=>{
                status.textContent="Consultando… "+n+" cartões | "+p+" páginas";
            },()=>cancelled||boardRoute()!==route);
            ({groups,skipped}=groupCards(cards,lists));
            total=cards.size;scannedBoard=board.id;scannedRoute=route;complete=true;
            const period=select.value==="all"?"quadro inteiro":
                new Date(range.lo).toLocaleDateString("pt-BR")+" a "+new Date(range.hi-1).toLocaleDateString("pt-BR");
            status.textContent=board.name+" — "+period+" — busca concluída.";
        }catch(e){groups=new Map();status.textContent=e.message+" Nenhum resultado parcial será usado para arquivar.";}
        finally{setBusy(false);render();}
    }

    async function archive(card,group){
        if(busy||!complete||boardRoute()!==scannedRoute)return;
        try{credentialsInMemory=getCredentials();}catch(e){status.textContent=e.message;return;}
        setBusy(true);status.textContent="Validando e arquivando "+card.name+"…";
        try{
            const boardId=scannedBoard, route=scannedRoute;
            const action=()=>{
                if(boardRoute()!==route)throw Error("Quadro alterado.");
                return archiveOne(request,card,group,boardId);
            };
            const changed=navigator.locks?.request
                ? await navigator.locks.request("flag-brasil-duplicados-"+boardId,{ifAvailable:true},lock=>{
                    if(!lock)throw Error("Outra aba está arquivando neste quadro. Aguarde.");
                    return action();
                })
                : await action();
            if(changed)archivedNow++;
            status.textContent=changed?"Cartão arquivado: "+card.name:"Cartão já estava arquivado.";
        }catch(e){status.textContent=e.message;}
        finally{
            if(group.filter(c=>!c.closed).length<2)resolved.add(card.pedido);
            setBusy(false);render();
        }
    }

    function render(){
        const scroll=results.scrollTop;results.replaceChildren();
        if(!complete)return;
        const entries=visibleGroups(groups,archivedToggle.checked,ignored,resolved);
        const actionable=entries.filter(e=>e[2]>=2).length;
        summary.textContent=actionable+" pendentes | "+archivedNow+" arquivados nesta revisão | "+total+" lidos | "+skipped+" sem ID inequívoco";
        for(const [id,cards,active] of entries){
            const box=E("div","","group");box.append(E("div","PEDIDO: "+id,"order"));
            for(const c of cards){
                const item=E("div","",c.closed?"card closed":"card");
                item.append(E("strong",c.name),E("div",(lists.get(c.idList)?.name||"Lista desconhecida")+" • "+(c.closed?"ARQUIVADO":"ATIVO")+" • "+new Date(created(c)).toLocaleDateString("pt-BR"),"small"));
                const actions=E("div","","row");
                if(/^[a-z0-9]+$/i.test(c.shortLink||""))actions.append(B("Abrir cartão",()=>window.open("https://trello.com/c/"+c.shortLink,"_blank","noopener")));
                if(!c.closed&&active>=2)actions.append(B("Arquivar",()=>archive(c,groups.get(id)),"danger"));
                item.append(actions);box.append(item);
            }
            box.append(B("Pular / manter cartões",()=>{ignored.add(id);render();}));
            results.append(box);
        }
        if(!entries.length)results.append(E("div","✓ Nenhum duplicado pendente neste filtro."));
        results.scrollTop=scroll;
    }

    // Navegação interna do Trello: nunca operar em resultados de outro quadro.
    let lastRoute=boardRoute();
    setInterval(()=>{
        const current=boardRoute();
        launch.hidden=(!current&&panel.hidden)||!panel.hidden;
        if(current!==lastRoute){
            lastRoute=current;
            if(scanning)cancelled=true;
            if(complete&&current!==scannedRoute){
                complete=false;groups=new Map();results.replaceChildren();summary.textContent="";
                status.textContent="Quadro alterado. Faça nova busca.";
            }
        }
    },500);
})();
