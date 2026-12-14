// Plain JS Conduit-like app: list via fetch, article via XMLHttpRequest, login via fetch POST, live banner via EventSource.
(function () {
  var view = document.getElementById('view');
  var banner = document.getElementById('banner');
  var navLogin = document.getElementById('nav-login');

  function el(tag, text, attrs) {
    var n = document.createElement(tag);
    if (text) n.textContent = text;
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }
  function show() {
    view.replaceChildren.apply(view, arguments);
  }
  function link(text, href) {
    return el('a', text, { href: href, 'data-link': '' });
  }

  function list() {
    show(el('p', 'Loading articles...'));
    fetch('/api/articles?limit=10')
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var nodes = [el('h1', 'Global Feed (' + data.articlesCount + ')')];
        data.articles.forEach(function (a) {
          var box = el('div', '', { class: 'preview' });
          var h = el('h2');
          h.appendChild(link(a.title, '/article/' + a.slug));
          box.appendChild(h);
          box.appendChild(el('p', a.description));
          box.appendChild(el('div', a.author.username + ' - ' + a.createdAt, { class: 'meta' }));
          nodes.push(box);
        });
        show.apply(null, nodes);
      });
  }

  function tags() {
    var box = document.getElementById('tags');
    box.replaceChildren(el('p', 'Fetching tags...'));
    fetch('/api/tags')
      .then(function (r) {
        if (!r.ok) throw new Error('tags ' + r.status);
        return r.json();
      })
      .then(function (data) {
        box.replaceChildren.apply(box, data.tags.map(function (t) { return el('span', t, { class: 'tag' }); }));
      })
      .catch(function () { box.replaceChildren(el('p', 'Tags unavailable', { class: 'error' })); });
  }

  function article(slug) {
    show(el('p', 'Loading article...'));
    var xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/articles/' + encodeURIComponent(slug));
    xhr.onload = function () {
      if (xhr.status !== 200) return show(el('p', 'Article not found', { class: 'error' }));
      var a = JSON.parse(xhr.responseText).article;
      show(el('h1', a.title), el('div', 'By ' + a.author.username, { class: 'meta' }), el('p', a.body));
    };
    xhr.send();
  }

  function login() {
    var email = el('input', '', { type: 'email', name: 'email', placeholder: 'Email' });
    var pass = el('input', '', { type: 'password', name: 'password', placeholder: 'Password' });
    var err = el('p', '', { class: 'error' });
    var form = el('form');
    form.append(el('h1', 'Sign in'), err, email, pass, el('button', 'Sign in', { type: 'submit' }));
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      fetch('/api/users/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user: { email: email.value, password: pass.value } }),
      })
        .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); })
        .then(function (res) {
          if (!res.ok) return (err.textContent = Object.keys(res.body.errors).join(', ') + ' is invalid');
          localStorage.setItem('token', res.body.user.token);
          navLogin.textContent = res.body.user.username;
          history.pushState(null, '', '/');
          route();
        });
    });
    show(form);
  }

  function route() {
    var path = location.pathname;
    var m = /^\/article\/(.+)$/.exec(path);
    if (m) article(decodeURIComponent(m[1]));
    else if (path === '/login') login();
    else list();
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-link]');
    if (!a) return;
    e.preventDefault();
    history.pushState(null, '', a.getAttribute('href'));
    route();
  });
  window.addEventListener('popstate', route);

  var live = new EventSource('/api/live');
  live.onmessage = function (e) {
    var n = JSON.parse(e.data);
    if (n.type !== 'new-article') return;
    banner.hidden = false;
    banner.textContent = 'New article: ' + n.title;
  };

  tags();
  route();
})();
