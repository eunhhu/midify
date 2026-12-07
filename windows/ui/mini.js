// 트레이 미니 플레이어. 상태는 앱이 'now'·'update' 이벤트로 넘기고(windows/src-tauri/src/bridge.rs, updater.rs),
// 버튼은 mini_command로 돌려보낸다 → 앱이 웹(apps/web/src/lib/desktop.ts)에 전한다.
// 곡 정보는 서버에서 온 글자라 textContent로만 넣는다 (innerHTML 없음).
;(function () {
  var T = window.__TAURI__
  var $ = function (id) {
    return document.getElementById(id)
  }
  var invoke = function (c, a) {
    return T.core.invoke(c, a || {})
  }
  var cmd = function (c, arg) {
    return invoke('mini_command', { cmd: c, arg: arg === undefined ? null : arg }).catch(function () {})
  }

  var STATUS = { pending: '대기 중', matching: '음원 찾는 중', downloading: '받는 중', processing: '변환 중', failed: '못 가져옴' }
  var REPEAT = { off: '반복', all: '전체 반복', one: '한 곡 반복' }

  var now = null // 웹이 보낸 상태 (lib/desktop.ts의 snapshot)
  var nowAt = 0 // 받은 시각: 재생 중이면 그사이 흐른 만큼 진행 막대를 앞으로
  var update = null
  var queueKey = ''
  var dragging = null // 끄는 중인 위치 (0~1)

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

  function render() {
    var it = now && now.item
    $('title').textContent = it ? it.title : '재생 중인 곡 없음'
    var sub = $('sub')
    sub.className = 'sub'
    sub.textContent = ''
    if (now && now.waiting) {
      sub.className = 'sub waiting'
      sub.textContent = '곡을 준비하는 중'
    } else if (it) {
      if (it.youtube) {
        var b = document.createElement('span')
        b.className = 'badge'
        b.textContent = 'YouTube'
        sub.appendChild(b)
      }
      sub.appendChild(document.createTextNode(it.artist || ''))
    } else {
      sub.textContent = '창을 열어 곡을 골라 보세요'
    }

    var art = $('art')
    var url = it && it.artworkUrl && /^https?:\/\//.test(it.artworkUrl) ? it.artworkUrl : null
    if (url) {
      if (art.getAttribute('src') !== url) art.src = url
      art.hidden = false
    } else {
      art.hidden = true
      art.removeAttribute('src')
    }

    var like = $('like')
    like.hidden = !it
    like.setAttribute('aria-pressed', String(!!(now && now.liked)))
    like.title = now && now.liked ? '좋아요 취소' : '좋아요'

    var paused = !now || now.paused
    // SVG 요소엔 .hidden 속성이 없다 → 속성으로
    $('ic-play').toggleAttribute('hidden', !paused)
    $('ic-pause').toggleAttribute('hidden', paused)
    $('play').setAttribute('aria-label', paused ? '재생' : '일시정지')
    $('play').classList.toggle('busy', !!(now && !now.paused && (now.buffering || now.waiting)))
    var hasQueue = !!(now && now.queue && now.queue.items.length)
    $('play').disabled = !hasQueue && !it
    $('prev').disabled = !it
    $('next').disabled = !it

    var sh = $('shuffle')
    sh.setAttribute('aria-pressed', String(!!(now && now.shuffle)))
    sh.title = now && now.shuffle ? '셔플 끄기 (원래 순서로)' : '셔플'
    sh.disabled = !hasQueue
    var rp = (now && now.repeat) || 'off'
    var re = $('repeat')
    re.setAttribute('aria-pressed', String(rp !== 'off'))
    re.title = REPEAT[rp] + (rp === 'off' ? '' : ' 중')
    $('repeat-one').toggleAttribute('hidden', rp !== 'one')
    re.disabled = !now

    var err = $('error')
    err.hidden = !(now && now.error)
    err.textContent = (now && now.error) || ''

    $('scrub').classList.toggle('off', !(it && now.duration > 0))
    renderQueue()
    tick()
  }

  function tick() {
    var d = (now && now.duration) || 0
    var p = dragging !== null ? dragging * d : position()
    var f = d > 0 ? Math.min(1, p / d) : 0
    $('fill').style.width = f * 100 + '%'
    $('knob').style.left = f * 100 + '%'
    $('pos').textContent = fmt(p)
    $('rem').textContent = '-' + fmt(d - p)
  }

  function frame() {
    if (now && !now.paused) tick()
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)

  function renderQueue() {
    var q = (now && now.queue) || { current: -1, items: [] }
    var key = q.current + '|' + q.items.map(function (i) { return i.index + ':' + i.trackId + ':' + i.status }).join(',')
    if (key === queueKey) return
    queueKey = key
    var box = $('queue')
    box.textContent = ''
    if (!q.items.length) {
      var e = document.createElement('div')
      e.className = 'empty'
      e.textContent = now ? '큐가 비어 있어요 — 창에서 곡을 골라보세요' : '창을 열어 로그인하거나 곡을 골라보세요'
      box.appendChild(e)
      return
    }
    q.items.forEach(function (i) {
      var row = document.createElement('button')
      row.className = 'row' + (i.index === q.current ? ' current' : i.index < q.current ? ' played' : '')
      var t = document.createElement('span')
      t.className = 't'
      t.textContent = i.title
      if (i.artist) {
        var a = document.createElement('span')
        a.className = 'a'
        a.textContent = ' · ' + i.artist
        t.appendChild(a)
      }
      row.appendChild(t)
      if (i.status && i.status !== 'ready') {
        var s = document.createElement('span')
        s.className = 'status' + (i.status === 'failed' ? ' failed' : '')
        s.textContent = STATUS[i.status] || i.status
        row.appendChild(s)
      }
      row.title = i.status === 'failed' ? '다시 가져오기' : '이 곡 재생'
      row.addEventListener('click', function () {
        if (i.status === 'failed') cmd('retry', i.trackId)
        else cmd('jump', i.index)
      })
      box.appendChild(row)
    })
    scrollToCurrent()
  }

  function scrollToCurrent() {
    var cur = $('queue').querySelector('.row.current')
    if (cur) cur.scrollIntoView({ block: 'center' })
  }

  function renderUpdate() {
    var box = $('update')
    var text = $('update-text')
    var btn = $('update-btn')
    var u = update || {}
    btn.hidden = false
    btn.onclick = null
    switch (u.phase) {
      case 'ready':
        text.textContent = '새 버전 v' + u.version + ' 준비됨'
        btn.textContent = '다시 시작해 업데이트'
        btn.onclick = function () { cmd('install') }
        break
      case 'manual':
        text.textContent = '새 버전 v' + u.version
        btn.textContent = '설치 파일 받기'
        btn.onclick = function () { cmd('download') }
        break
      case 'downloading':
        text.textContent = '새 버전 받는 중 ' + Math.round((u.progress || 0) * 100) + '%'
        btn.hidden = true
        break
      case 'installing':
        text.textContent = '설치하는 중…'
        btn.hidden = true
        break
      case 'failed':
        text.textContent = u.message || '업데이트하지 못했어요'
        btn.textContent = '다시 확인'
        btn.onclick = function () { cmd('check') }
        break
      default:
        box.hidden = true
        return
    }
    box.hidden = false
  }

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
  function release(e) {
    if (dragging === null) return
    var sec = frac(e) * now.duration
    dragging = null
    scrub.classList.remove('drag')
    // 서버에서 새 위치가 올 때까지 여기서 먼저 옮겨 둔다
    now.position = sec
    nowAt = performance.now()
    tick()
    cmd('seek', sec)
  }
  scrub.addEventListener('pointerup', release)
  scrub.addEventListener('pointercancel', function () {
    dragging = null
    scrub.classList.remove('drag')
    tick()
  })

  // ---- 버튼
  $('play').addEventListener('click', function () { cmd('toggle') })
  $('prev').addEventListener('click', function () { cmd('prev') })
  $('next').addEventListener('click', function () { cmd('next') })
  $('shuffle').addEventListener('click', function () { cmd('shuffle') })
  $('repeat').addEventListener('click', function () { cmd('repeat') })
  $('like').addEventListener('click', function () { cmd('like') })
  $('open').addEventListener('click', function () { cmd('open') })
  $('quit').addEventListener('click', function () { cmd('quit') })
  $('hint-x').addEventListener('click', function () { $('hint').hidden = true })
  addEventListener('keydown', function (e) {
    if (e.key === 'Escape') cmd('hide')
    else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault()
      cmd('toggle')
    }
  })

  function refresh() {
    return invoke('mini_ready').then(function (r) {
      now = r.now || null
      nowAt = performance.now()
      update = r.update || null
      // 빌드 번호도: 버전 글자가 같아도 업데이트됐는지 보이게
      $('version').textContent = r.app && r.app.version ? 'v' + r.app.version + (r.app.build ? ' · ' + r.app.build : '') : ''
      render()
      renderUpdate()
    })
  }

  T.event.listen('now', function (e) {
    now = e.payload
    nowAt = performance.now()
    render()
  })
  T.event.listen('update', function (e) {
    update = e.payload
    renderUpdate()
  })
  T.event.listen('shown', function (e) {
    $('hint').hidden = !e.payload
    refresh().then(scrollToCurrent)
  })
  refresh()
})()
