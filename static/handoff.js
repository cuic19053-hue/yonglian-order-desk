// 01 本地扩展了分发版的版本核验钩子。重新同步时保留 guards。
(() => {
  'use strict'
  function mount(title, collect, guards = {}) {
    const host = document.createElement('yl-handoff')
    const root = host.attachShadow({mode:'open'})
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(`
        :host { all:initial; font:14px/1.55 "Microsoft YaHei UI",system-ui,sans-serif; color:#193f3a; }
        * { box-sizing:border-box }
        button,input,select { font:inherit;color:inherit; border-radius:8px; border:1px solid #bdd0ca; padding:7px 12px; background:white; min-width:0 }
        button {cursor:pointer;font-weight:600} button:hover {background:#e7f4ed}
        button:focus-visible,select:focus-visible,input:focus-visible {outline:3px solid #c07b2a}
        button:disabled{opacity:.45;cursor:default}
        .primary,#open {background:#125e53;color:#fff;border-color:#125e53}
        #open {position:fixed;right:0;top:62%;z-index:900;writing-mode:vertical-rl;letter-spacing:2px;
          padding:11px 5px;border-radius:9px 0 0 9px;font-size:13px;box-shadow:0 2px 9px #10251c24}
        #open:hover,.primary:hover {background:#0e473d}
        #open.left {right:auto;left:0;border-radius:0 9px 9px 0}
        @media(max-width:1000px) {
          :host([data-nav]) {display:flex;flex:1;min-width:0}
          :host([data-nav][data-left]) {order:-1}
          :host([data-nav]) #open {position:static;writing-mode:horizontal-tb;letter-spacing:0;
            width:100%;border-radius:0;box-shadow:none;padding:4px 1px;min-height:42px}
        }
        dialog {margin:auto; inset:0; padding:0; border:none; border-radius:16px;
          background:#f4f7f5; color:inherit; width:min(710px,94vw); max-width:96vw; max-height:94dvh; box-shadow:0 14px 60px #042a2444}
        dialog[open] {display:flex;flex-direction:column}
        dialog::backdrop{background:#09282580}
        header,footer,form {display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:14px 20px}
        header,footer {background:white;justify-content:space-between}
        header>div {flex:1;min-width:170px}
        h2 {font-size:20px;line-height:1.4;margin:2px 0}
        small,output {font-size:12px;color:#526b65}
        form {padding-bottom:8px} input {flex:1;width:140px} select {max-width:100%}
        #stats {padding:0 20px 10px} #list {overflow:auto;overscroll-behavior:contain;padding:0 18px 12px;min-height:80px}
        section {padding:12px 15px;background:white;border:1px solid #dce7e0;border-radius:10px;margin-bottom:8px;overflow-wrap:anywhere}
        strong {display:block;font-size:15px;margin:3px 0}
        p {margin:0 0 4px;color:#435e58}
        b {font-size:12px;color:#77540c;margin-right:9px}
        [data-level="1"] b {color:#af3927} [data-level="3"] b {color:#42756a}
        span {color:#096050} footer small {flex:1;min-width:135px} #note {display:block}
        #note[data-stale] {color:#ad311b;font-size:14px;font-weight:700}
        #list[data-stale] {opacity:.48}
        @media(max-width:520px){header,footer,form {padding:10px 12px;gap:5px} h2{font-size:16px}
          #list {padding:0 10px} button,input,select {font-size:13px;padding:7px} #stats{padding:0 12px 7px}
          select{max-width:54%} footer small {flex-basis:100%} #open {padding:9px 3px}}
        @media print { :host {display:none} }
    `)
    root.adoptedStyleSheets = [sheet]
    root.innerHTML = `
      <button id="open" title="打开交接单 (Alt + J)" aria-haspopup="dialog">交接单</button>
      <dialog aria-labelledby="heading">
        <header><div><small id="stamp"></small><h2 id="heading"></h2></div>
          <button id="side" title="把交接单按钮移到另一侧">换边</button><button id="close" autofocus>关闭</button>
        </header>
        <form><select aria-label="筛选交接环节"></select><input type="search" placeholder="搜单号、批次或问题" aria-label="查找交接项">
          <button type="button" id="refresh">刷新</button></form>
        <output id="stats" aria-live="polite"></output><div id="list" tabindex="0"></div>
        <footer><small>本页演示快照，需人工核实。导出仅含筛选结果，请先检查敏感信息。<output id="note" role="status"></output></small>
          <button id="copy">复制</button><button class="primary" id="save">下载交接单</button></footer>
      </dialog>`
    const $ = selector => root.querySelector(selector)
    const dialog = $('dialog'), search = $('input'), group = $('select'), list = $('#list')
    const levels = ['','优先核对','待办理','参考']
    const clean = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g,' ').trim()
    const element = (parent, tag, value) => {
      const el = document.createElement(tag)
      el.textContent = value
      parent.append(el)
      return el
    }
    let records = [], report = '', failed = false, snapshot, refreshing = false, stale = ''
    function invalidate(reason = '订单已更新，请刷新交接单后再使用。') {
      if (!dialog.open || refreshing) return
      stale = reason
      $('#note').textContent = stale
      $('#note').toggleAttribute('data-stale', true)
      list.toggleAttribute('data-stale', true)
      $('#save').disabled = $('#copy').disabled = true
    }
    host.invalidate = invalidate
    async function verified() {
      if (stale || refreshing || failed) return false
      const shown = report, version = snapshot
      try {
        if (!guards.check || await guards.check(version))
          return !stale && !refreshing && dialog.open && shown === report && version === snapshot
        invalidate()
      } catch { invalidate('本机连接中断，无法核对版本。请恢复连接后刷新。') }
      return false
    }
    $('#heading').textContent = title
    function render() {
      const needle = search.value.trim().toLowerCase()
      const items = records.filter(x => (!group.value || x.group === group.value) && x.text.toLowerCase().includes(needle))
      list.replaceChildren()
      $('#note').textContent = stale
      $('#stats').textContent = failed ? '数据读取失败，不能判断是否办结' :
        '显示 '+items.length+' / '+records.length+' 条　其中优先核对 '+items.filter(x=>x.level===1).length+' 条'
      if (!items.length) element(list,'p',failed?'请等待业务页就绪，刷新后重试。':records.length?'没有匹配项，请更换筛选条件。':'当前规则未发现待交接项，请核对原始记录。')
      for (const row of items) {
        const card = element(list,'section','')
        card.dataset.level = row.level
        element(card,'b',levels[row.level])
        element(card,'small',row.group)
        element(card,'strong',row.key)
        element(card,'p',row.evidence)
        element(card,'span',row.next)
      }
      list.scrollTop = 0
      report = [title,$('#stamp').textContent,'仅供本地演示和人工复核 · 筛选结果 '+items.length+' 条','',
        ...items.map(x=>x.text)].join('\r\n')
      $('#save').disabled = $('#copy').disabled = !!stale || refreshing || !items.length
    }
    async function refresh() {
      if (refreshing) return
      refreshing = true
      $('#save').disabled = $('#copy').disabled = true
      $('#note').textContent = '正在核对版本…'
      const prev = group.value
      try {
        snapshot = await guards.refresh?.()
        stale = ''
        $('#note').removeAttribute('data-stale')
        list.removeAttribute('data-stale')
        records = []
        failed = false
        collect((area,id,detail,action,level=2)=>{
          const [group,key,evidence,next] = [area,id,detail,action].map(clean)
          const text = '【'+levels[level]+'】'+group+' · '+key+'\r\n'+evidence+'\r\n'+next+'\r\n'
          records.push({group,key,evidence,next,level,text})
        })
      } catch (e) {
        failed = true
        records = []
        stale = '无法读取最新进度，请检查连接并刷新。'
      } finally { refreshing = false }
      group.replaceChildren(new Option('全部环节',''))
      for (const g of new Set(records.map(x=>x.group))) group.add(new Option(g,g))
      if(records.some(x=>x.group===prev)) group.value = prev
      records.sort((a,b)=>a.level-b.level)
      $('#stamp').textContent = '交接单　/　生成于 '+new Date().toLocaleString('zh-CN',{hour12:false})
      render()
    }
    function open() {
      if(dialog.open || document.querySelector('dialog[open]'))return
      group.value = search.value = ''
      refresh()
      dialog.showModal()
    }
    $('#open').onclick = open
    $('#side').onclick = () => host.toggleAttribute('data-left', $('#open').classList.toggle('left'))
    $('#close').onclick = () => dialog.close()
    $('#refresh').onclick = refresh
    $('form').onsubmit = e => e.preventDefault()
    group.onchange = search.oninput = render
    $('#save').onclick = async () => {
      if (!await verified()) return
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob(['\ufeff',report],{type:'text/plain;charset=utf-8'}))
      link.download = title+'-交接单.txt'
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    }
    $('#copy').onclick = async () => {
      if (!await verified()) return
      try { await navigator.clipboard.writeText(report); $('#note').textContent='已复制筛选结果' }
      catch { $('#note').textContent='浏览器未允许复制，可下载文本。' }
    }
    for(const type of ['click','input','change','keydown','keyup','submit','pointerdown']) {
      root.addEventListener(type,e=>e.stopPropagation())
    }
    document.addEventListener('keydown', e=>{
      if (e.altKey && e.code==='KeyJ') { e.preventDefault();open() }
    },true)
    document.body.append(host)
  }
  window.ylHandoff = mount
})()

