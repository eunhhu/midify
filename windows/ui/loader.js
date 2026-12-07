// 앱을 켜면 먼저 이 화면. 서버가 닿으면 웹(midify 서버)으로 넘어가고, 안 닿으면 점점 늘어나는 간격으로 다시 해 본다.
// 한 번이라도 닿았던 적이 있으면 '저장한 곡으로 열기'도 보인다: 웹의 서비스 워커가 앱 화면을 내주고, 이 기기에 저장한 곡은 인터넷 없이 들린다.
// (저절로 넘어가지는 않는다: 서비스 워커가 없으면 WebView2 오류 화면에 갇혀 다시 시도할 길이 없다)
// 서버 주소는 앱이 넣어 둔다 (windows/src-tauri/src/shell.rs의 __MIDIFY_DESKTOP__)
;(function () {
  var info = window.__MIDIFY_DESKTOP__ || {}
  var server = info.server
  var msg = document.getElementById('msg')
  var retry = document.getElementById('retry')
  var offline = document.getElementById('offline')
  var tries = 0
  var timer = null
  var REACHED = 'midify.loader.reached'
  function reached() {
    try {
      return localStorage.getItem(REACHED) === server
    } catch (e) {
      return false
    }
  }

  function go() {
    clearTimeout(timer)
    retry.hidden = true
    msg.textContent = '연결하는 중…'
    var ctl = new AbortController()
    var t = setTimeout(function () {
      ctl.abort()
    }, 8000)
    // 다른 출처라 응답 내용은 못 읽지만(no-cors) 닿았는지는 안다
    fetch(server + '/api/health', { mode: 'no-cors', cache: 'no-store', signal: ctl.signal }).then(
      function () {
        clearTimeout(t)
        try {
          localStorage.setItem(REACHED, server)
        } catch (e) {}
        location.replace(server + '/')
      },
      function () {
        clearTimeout(t)
        tries++
        msg.textContent = navigator.onLine ? '서버에 연결할 수 없어요. 잠시 후 다시 해 볼게요' : '인터넷에 연결되어 있지 않아요'
        retry.hidden = false
        offline.hidden = !reached()
        timer = setTimeout(go, Math.min(30000, 2000 * tries))
      },
    )
  }
  retry.addEventListener('click', go)
  offline.addEventListener('click', function () {
    clearTimeout(timer)
    location.replace(server + '/')
  })
  addEventListener('online', go)
  if (server) go()
  else msg.textContent = '서버 주소가 없어요'
})()
