(() => {
  const tokenKey = 'qieman.arriveToken';
  const form = document.getElementById('bind-form');
  const status = document.getElementById('arrive-status');
  const forget = document.getElementById('forget');
  const submit = document.getElementById('bind-submit');

  const endpoint = () => String(window.CabinPublication?.classEndpoint || '').replace(/\/$/, '');

  function say(text) {
    status.textContent = text || '';
  }

  function readToken() {
    try { return localStorage.getItem(tokenKey) || ''; }
    catch { return ''; }
  }

  function writeToken(token) {
    localStorage.setItem(tokenKey, token);
  }

  function showForm(visible) {
    form.hidden = !visible;
  }

  async function post(path, body) {
    const base = endpoint();
    if (!base) throw new Error('教室接口还没有配置');
    const response = await fetch(base + path, {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    return {ok:response.ok, status:response.status, data};
  }

  function describe(occupant) {
    const who = occupant.displayName + '（' + occupant.studentNo + '）已到。';
    if (occupant.seat) return who + '座位 ' + String(occupant.seat).padStart(2, '0') + '。';
    return who + '先在讲台旁等候。';
  }

  async function checkIn(token) {
    say('正在报到…');
    showForm(false);
    const result = await post('/arrive', {arriveToken:token});
    if (result.ok) {
      say(describe(result.data.occupant));
      return;
    }
    say(result.data.error || '报到没有完成');
    if (result.status === 401) showForm(true);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const studentNo = document.getElementById('student-no').value.trim();
      const classCode = document.getElementById('class-code').value;
      const result = await post('/bind', {studentNo, classCode, displayName:null});
      if (!result.ok) {
        say(result.data.error || '绑定没有完成');
        return;
      }
      try { writeToken(result.data.arriveToken); }
      catch {
        say('绑定成功，但这台设备没能记住报到凭证。');
        return;
      }
      document.getElementById('class-code').value = '';
      say('绑定成功');
      try { await checkIn(result.data.arriveToken); }
      catch (error) {
        say('绑定成功。' + (error.message || '报到时连不上教室。'));
      }
    } catch (error) {
      say(error.message || '教室服务暂时连不上，请稍后再试。');
    } finally {
      submit.disabled = false;
    }
  });

  forget.addEventListener('click', () => {
    try { localStorage.removeItem(tokenKey); }
    catch { /* The form is still usable if storage is blocked. */ }
    showForm(true);
    say('已清除这台设备上的报到凭证。这不会释放学号；换设备需要老师重置绑定。');
  });

  const token = readToken();
  if (!token) {
    showForm(true);
    say('第一次请填写学号和老师在班里告知的学期口令。以后打开这个页面就是「我到了」。');
    return;
  }
  checkIn(token).catch(error => say(error.message || '教室服务暂时连不上，请稍后再试。'));
})();
