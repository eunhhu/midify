// 화면 위 오버레이. 곡 상태는 앱이 'now'(웹이 보낸 그대로), 모양은 'island'({mode, alert})로 넘긴다 (windows/src-tauri/src/island.rs).
// 버튼은 미니 플레이어와 같은 mini_command로 돌려보낸다 → 앱이 웹(apps/web/src/lib/desktop.ts)에 전한다.
// 곡 정보는 서버에서 온 글자라 textContent로만 넣는다 (innerHTML 없음).
;(function () {
  var T = window.__TAURI__
  var $ = function (id) {
    return document.getElementById(id)
  }
  var cmd = function (c, arg) {
    return T.core.invoke('mini_command', { cmd: c, arg: arg === undefined ? null : arg }).catch(function () {})
  }

  var STEPS = ['찾는 중', '받는 중', '변환 중', '재생']
  var CHECK = '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>' // 고정 문자열 (곡 정보 아님)

  var now = null // 웹이 보낸 상태 (lib/desktop.ts의 snapshot)
  var nowAt = 0 // 받은 시각: 재생 중이면 그사이 흐른 만큼 진행 막대를 앞으로
  var mode = 'hidden'
  var alert = false // 곡이 바뀐 직후 4초 → 펼쳤으면 '지금 재생', 손잡이면 깜빡임
  var dragging = null // 끄는 중인 위치 (0~1)
  var stepsKey = ''

  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec || 0))
    var m = Math.floor(sec / 60)
    var s = sec % 60
    return m + ':' + (s < 10 ? '0' : '') + s
  }

  function position() {
    if (!now) return 0
    var p = now.position || 0
    if (!now.paused && !now.buffering && !now.waiting) p += (performance.now() - nowAt) / 1000
    return Math.min(p, now.duration || p)
  }

  /** 지금 곡의 큐 상태 (pending · matching · downloading · processing · ready · failed) */
  function currentStatus() {
    var q = now && now.queue
    if (!q) return null
    for (var i = 0; i < q.items.length; i++) if (q.items[i].index === q.current) return q.items[i].status
    return null
  }

  function setArt(img, url) {
    if (url) {
      if (img.getAttribute('src') !== url) img.src = url
      img.hidden = false
    } else {
      img.hidden = true
      img.removeAttribute('src')
    }
  }

  function render() {
    var it = now && now.item
    var waiting = !!(now && now.waiting)
    var b = document.body
    b.className = 'm-' + mode + (waiting ? ' waiting' : '') + (alert ? ' alert' : '') + (!now || now.paused || waiting ? ' paused' : '')

    var url = it && it.artworkUrl && /^https?:\/\//.test(it.artworkUrl) ? it.artworkUrl : null
    setArt($('p-art'), url)
    setArt($('art'), url)

    $('label').textContent = waiting ? '곡을 준비하는 중' : alert ? '지금 재생' : 'midify'
    $('title').textContent = it ? it.title : ''
    $('artist').textContent = it ? it.artist || '' : ''

    var like = $('like')
    like.setAttribute('aria-pressed', String(!!(now && now.liked)))
    like.title = now && now.liked ? '좋아요 취소' : '좋아요'

    var paused = !now || now.paused
    $('ic-play').toggleAttribute('hidden', !paused)
    $('ic-pause').toggleAttribute('hidden', paused)
    $('play').setAttribute('aria-label', paused ? '재생' : '일시정지')
    $('play').title = paused ? '재생' : '일시정지'
    $('scrub').classList.toggle('off', !(it && now.duration > 0))

    renderSteps(waiting ? currentStatus() : null)
    tick()
  }

  // 찾는 중 → 받는 중 → 변환 중 → 재생. 못 가져왔으면 그 자리에 '못 가져옴'
  function renderSteps(status) {
    var key = String(status)
    if (key === stepsKey) return
    stepsKey = key
    var box = $('steps')
    box.textContent = ''
    if (status === null) return
    var cur = status === 'downloading' ? 1 : status === 'processing' ? 2 : status === 'ready' ? 3 : 0
    var failed = status === 'failed'
    STEPS.forEach(function (label, i) {
      var li = document.createElement('li')
      li.className = i < cur ? 'done' : i === cur ? (failed ? 'cur failed' : 'cur') : ''
      var dot = document.createElement('span')
      dot.className = 'dot'
      if (i < cur) dot.innerHTML = CHECK
      li.appendChild(dot)
      var t = document.createElement('span')
      t.textContent = failed && i === cur ? '못 가져옴' : label
      li.appendChild(t)
      box.appendChild(li)
    })
  }

  function tick() {
    var d = (now && now.duration) || 0
    var p = dragging !== null ? dragging * d : position()
    var f = d > 0 ? Math.min(1, p / d) : 0
    $('fill').style.width = f * 100 + '%'
    $('knob').style.left = f * 100 + '%'
    $('h-fill').style.width = f * 100 + '%'
    $('pos').textContent = fmt(p)
    $('rem').textContent = '-' + fmt(d - p)
  }

  function frame() {
    if (now && !now.paused && mode !== 'hidden') tick()
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)

  // ---- 진행 막대: 누르거나 끌어서 이동
  var scrub = $('scrub')
  function frac(e) {
    var r = scrub.getBoundingClientRect()
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
  }
  scrub.addEventListener('pointerdown', function (e) {
    if (!now || !(now.duration > 0)) return
    scrub.setPointerCapture(e.pointerId)
    scrub.classList.add('drag')
    dragging = frac(e)
    tick()
  })
  scrub.addEventListener('pointermove', function (e) {
    if (dragging === null) return
    dragging = frac(e)
    tick()
  })
  scrub.addEventListener('pointerup', function (e) {
    if (dragging === null) return
    var sec = frac(e) * now.duration
    dragging = null
    scrub.classList.remove('drag')
    now.position = sec // 웹에서 새 위치가 올 때까지 여기서 먼저 옮겨 둔다
    nowAt = performance.now()
    tick()
    cmd('seek', sec)
  })
  scrub.addEventListener('pointercancel', function () {
    dragging = null
    scrub.classList.remove('drag')
    tick()
  })

  // ---- 버튼
  $('play').addEventListener('click', function () { cmd('toggle') })
  $('prev').addEventListener('click', function () { cmd('prev') })
  $('next').addEventListener('click', function () { cmd('next') })
  $('like').addEventListener('click', function () { cmd('like') })
  $('open').addEventListener('click', function () { cmd('open') })
  $('art-btn').addEventListener('click', function () { cmd('open') })
  // 기본 우클릭 메뉴(뒤로·새로 고침 등)는 띄우지 않는다
  addEventListener('contextmenu', function (e) { e.preventDefault() })

  T.core.invoke('mini_ready').then(function (r) {
    now = r.now || null
    nowAt = performance.now()
    var s = r.island || {}
    mode = s.mode || 'hidden'
    alert = !!s.alert
    render()
  }, function () {})

  T.event.listen('now', function (e) {
    now = e.payload
    nowAt = performance.now()
    render()
  })
  T.event.listen('island', function (e) {
    mode = e.payload.mode
    alert = !!e.payload.alert
    render()
  })
})()
