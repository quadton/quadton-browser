// QuickJS page-global bootstrap. DOM state lives in Rust; this file wraps the
// small host API exposed by quadton-scripts with browser-like objects.

(function () {
  'use strict';

  var __listeners = new Map();
  var __nodes = new Map();
  var __timers = new Map();
  var __timerSeq = 0;
  var __fetches = new Map();
  var __fetchSeq = 0;

  function __report(e) {
    var text;
    try {
      text = e && e.stack ? String(e.stack) : String(e);
    } catch (_) {
      text = 'Script error';
    }
    try { __qt_report_error(String(text)); } catch (_) {}
  }

  function __listen(key, type, fn, options) {
    if (typeof fn !== 'function' && !(fn && typeof fn.handleEvent === 'function')) return;
    var capture = false;
    var once = false;
    if (typeof options === 'boolean') capture = options;
    else if (options && typeof options === 'object') {
      capture = !!options.capture;
      once = !!options.once;
    }
    var list = __listeners.get(key);
    if (!list) { list = []; __listeners.set(key, list); }
    for (var i = 0; i < list.length; i++) {
      if (list[i].type === type && list[i].fn === fn && list[i].capture === capture) return;
    }
    list.push({ type: String(type), fn: fn, capture: capture, once: once });
  }

  function __unlisten(key, type, fn, options) {
    var capture = typeof options === 'boolean' ? options : !!(options && options.capture);
    var list = __listeners.get(key);
    if (!list) return;
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i].type === String(type) && list[i].fn === fn && list[i].capture === capture) {
        list.splice(i, 1);
      }
    }
  }

  function __invoke(entry, ev, capture) {
    var list = __listeners.get(entry.key);
    if (!list || list.length === 0) return;
    var snapshot = list.slice();
    ev.currentTarget = entry.id === -1 ? window : __wrapNode(entry.id);
    for (var i = 0; i < snapshot.length; i++) {
      var item = snapshot[i];
      if (ev.__immediate) break;
      if (item.capture !== capture) continue;
      if (item.type !== ev.type) continue;
      if (item.once) __unlisten(entry.key, item.type, item.fn, { capture: item.capture });
      try {
        if (typeof item.fn === 'function') item.fn.call(ev.currentTarget, ev);
        else item.fn.handleEvent(ev);
      } catch (err) {
        __report(err);
      }
    }
  }

  function __qt_dispatch_impl(nodeId, type, bubbles, detail) {
    var detailObj = {};
    if (detail) {
      try { detailObj = JSON.parse(detail); } catch (_) {}
    }
    var ev = {
      type: String(type),
      bubbles: !!bubbles,
      cancelable: true,
      defaultPrevented: false,
      __stopped: false,
      __immediate: false,
      target: null,
      currentTarget: null,
    };
    if (detailObj && typeof detailObj === 'object') {
      for (var k in detailObj) {
        if (Object.prototype.hasOwnProperty.call(detailObj, k) && !(k in ev)) ev[k] = detailObj[k];
      }
    }
    ev.preventDefault = function () { if (ev.cancelable) ev.defaultPrevented = true; };
    ev.stopPropagation = function () { ev.__stopped = true; };
    ev.stopImmediatePropagation = function () { ev.__stopped = true; ev.__immediate = true; };

    var path = [];
    if (nodeId < 0) {
      path.push({ id: -1, key: 'window' });
    } else {
      var cur = nodeId;
      path.push({ id: cur, key: 'n' + cur });
      while (cur > 0) {
        var parent = __qt_parent(cur);
        if (parent < 0) break;
        cur = parent;
        path.push({ id: cur, key: 'n' + cur });
      }
      if (bubbles) {
        if (cur !== 0) path.push({ id: 0, key: 'n0' });
        path.push({ id: -1, key: 'window' });
      }
    }
    ev.target = nodeId < 0 ? window : __wrapNode(nodeId);
    ev.currentTarget = ev.target;

    var i;
    // Capture phase from the root down to the target.
    for (i = path.length - 1; i >= 0; i--) {
      if (ev.__stopped) break;
      __invoke(path[i], ev, true);
    }
    // Target bubble listeners.
    if (!ev.__stopped) {
      __invoke(path[0], ev, false);
    }
    // Bubble phase.
    if (bubbles) {
      for (i = 1; i < path.length; i++) {
        if (ev.__stopped) break;
        __invoke(path[i], ev, false);
      }
    }
    return !!ev.defaultPrevented;
  }

  function __qt_dispatch(nodeId, type, bubbles, detail) {
    return __qt_dispatch_impl(nodeId, type, bubbles, detail);
  }

  function __qt_fire_timer(id) {
    var t = __timers.get(id);
    if (!t) return;
    if (!t.repeat) __timers.delete(id);
    try {
      t.fn.apply(window, t.args);
    } catch (err) {
      __report(err);
    }
  }

  function __qt_fetch_done(id, status, body, error) {
    var entry = __fetches.get(id);
    if (!entry) return;
    __fetches.delete(id);
    if (error !== null && error !== undefined) {
      var err = new Error(String(error));
      if (entry.xhr) entry.xhr.__fail(err);
      else entry.reject(err);
      return;
    }
    if (entry.xhr) {
      entry.xhr.__done(Number(status) || 0, String(body == null ? '' : body));
      return;
    }
    var text = String(body == null ? '' : body);
    entry.resolve({
      ok: status >= 200 && status < 300,
      status: Number(status) || 0,
      statusText: '',
      text: function () { return Promise.resolve(text); },
      json: function () {
        try { return Promise.resolve(JSON.parse(text)); }
        catch (err2) { return Promise.reject(err2); }
      },
    });
  }

  function __startFetch(raw, kind) {
    var result = JSON.parse(__qt_fetch_start(String(raw), String(kind)));
    if (!result || !result.ok) {
      throw new Error(result && result.error ? String(result.error) : 'Request blocked.');
    }
    return result.id;
  }

  // -------------------------------------------------------------------------
  // Event, CustomEvent and style/classList helpers
  // -------------------------------------------------------------------------

  function Event(type, init) {
    this.type = String(type);
    this.bubbles = !!(init && init.bubbles);
    this.cancelable = !(init && init.cancelable === false);
    this.defaultPrevented = false;
    this.__stopped = false;
    this.__immediate = false;
    this.target = null;
    this.currentTarget = null;
  }
  Event.prototype.preventDefault = function () { if (this.cancelable) this.defaultPrevented = true; };
  Event.prototype.stopPropagation = function () { this.__stopped = true; };
  Event.prototype.stopImmediatePropagation = function () { this.__stopped = true; this.__immediate = true; };

  function CustomEvent(type, init) {
    Event.call(this, type, init);
    this.detail = init && 'detail' in init ? init.detail : null;
  }
  CustomEvent.prototype = Object.create(Event.prototype);
  CustomEvent.prototype.constructor = CustomEvent;

  function __camelToKebab(name) {
    return String(name).replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
  }

  function __parseStyle(text) {
    var map = {};
    var parts = String(text || '').split(';');
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      var at = part.indexOf(':');
      if (at < 0) continue;
      var key = part.slice(0, at).trim().toLowerCase();
      var val = part.slice(at + 1).trim();
      if (key) map[key] = val;
    }
    return map;
  }

  function __styleText(map) {
    var out = [];
    for (var key in map) {
      if (Object.prototype.hasOwnProperty.call(map, key)) out.push(key + ': ' + map[key]);
    }
    return out.join('; ');
  }

  function __makeStyle(el) {
    return new Proxy({}, {
      get: function (_target, prop) {
        if (prop === 'setProperty') {
          return function (name, value, priority) {
            var map = __parseStyle(el.getAttribute('style') || '');
            var key = __camelToKebab(name).toLowerCase();
            if (value === null || value === undefined || value === '') delete map[key];
            else map[key] = String(value) + (priority ? ' !' + String(priority) : '');
            el.setAttribute('style', __styleText(map));
          };
        }
        if (prop === 'getPropertyValue') {
          return function (name) {
            var map = __parseStyle(el.getAttribute('style') || '');
            return map[__camelToKebab(name).toLowerCase()] || '';
          };
        }
        if (prop === 'removeProperty') {
          return function (name) {
            var map = __parseStyle(el.getAttribute('style') || '');
            var key = __camelToKebab(name).toLowerCase();
            var old = map[key] || '';
            delete map[key];
            el.setAttribute('style', __styleText(map));
            return old;
          };
        }
        if (prop === 'cssText') return el.getAttribute('style') || '';
        if (typeof prop !== 'string') return undefined;
        var map = __parseStyle(el.getAttribute('style') || '');
        return map[__camelToKebab(prop).toLowerCase()] || '';
      },
      set: function (_target, prop, value) {
        if (prop === 'cssText') {
          el.setAttribute('style', String(value));
          return true;
        }
        if (typeof prop !== 'string') return false;
        var map = __parseStyle(el.getAttribute('style') || '');
        var key = __camelToKebab(prop).toLowerCase();
        if (value === null || value === undefined || value === '') delete map[key];
        else map[key] = String(value);
        el.setAttribute('style', __styleText(map));
        return true;
      },
    });
  }

  function __classList(el) {
    function list() {
      var raw = el.getAttribute('class') || '';
      var parts = raw.split(/\s+/);
      var out = [];
      for (var i = 0; i < parts.length; i++) if (parts[i] && out.indexOf(parts[i]) < 0) out.push(parts[i]);
      return out;
    }
    function save(items) { el.setAttribute('class', items.join(' ')); }
    return {
      add: function () {
        var items = list();
        for (var i = 0; i < arguments.length; i++) {
          var name = String(arguments[i]);
          if (name && items.indexOf(name) < 0) items.push(name);
        }
        save(items);
      },
      remove: function () {
        var items = list();
        for (var i = 0; i < arguments.length; i++) {
          var at = items.indexOf(String(arguments[i]));
          if (at >= 0) items.splice(at, 1);
        }
        save(items);
      },
      toggle: function (name, force) {
        var token = String(name);
        var items = list();
        var at = items.indexOf(token);
        if (force === true) { if (at < 0) { items.push(token); save(items); } return true; }
        if (force === false) { if (at >= 0) { items.splice(at, 1); save(items); } return false; }
        if (at >= 0) { items.splice(at, 1); save(items); return false; }
        items.push(token); save(items); return true;
      },
      contains: function (name) { return list().indexOf(String(name)) >= 0; },
      replace: function (oldName, newName) {
        var items = list();
        var at = items.indexOf(String(oldName));
        if (at < 0) return false;
        items[at] = String(newName);
        save(items);
        return true;
      },
      item: function (index) { return list()[index] || null; },
      toString: function () { return list().join(' '); },
      get length() { return list().length; },
      get value() { return el.getAttribute('class') || ''; },
    };
  }

  // -------------------------------------------------------------------------
  // Node / Element / Document wrappers
  // -------------------------------------------------------------------------

  function Node() {}

  Node.prototype.addEventListener = function (type, fn, options) {
    __listen('n' + this.__id, type, fn, options);
  };
  Node.prototype.removeEventListener = function (type, fn, options) {
    __unlisten('n' + this.__id, type, fn, options);
  };
  Node.prototype.dispatchEvent = function (event) {
    if (!event || !event.type) return true;
    var extra = {};
    if ('detail' in event) extra.detail = event.detail;
    if ('value' in event) extra.value = event.value;
    var key = this.__id === 0 ? 'n0' : 'n' + this.__id;
    var saved = __listeners.get(key);
    var prevent = __qt_dispatch_impl(this.__id, event.type, !!event.bubbles, JSON.stringify(extra));
    return !prevent;
  };
  Node.prototype.appendChild = function (child) {
    if (!child || typeof child.__id !== 'number') throw new TypeError('appendChild requires a Node');
    if (__qt_append(this.__id, child.__id) < 0) throw new Error('Invalid DOM operation');
    return child;
  };
  Node.prototype.removeChild = function (child) {
    if (!child || typeof child.__id !== 'number') throw new TypeError('removeChild requires a Node');
    if (__qt_remove_child(this.__id, child.__id) < 0) throw new Error('Node is not a child');
    return child;
  };
  Node.prototype.insertBefore = function (child, ref) {
    if (!child || typeof child.__id !== 'number') throw new TypeError('insertBefore requires a Node');
    var refId = ref && typeof ref.__id === 'number' ? ref.__id : -1;
    if (__qt_insert_before(this.__id, child.__id, refId) < 0) throw new Error('Invalid DOM operation');
    return child;
  };
  Node.prototype.remove = function () { __qt_remove(this.__id); };
  Node.prototype.contains = function (other) {
    return !!(other && typeof other.__id === 'number' && __qt_contains(this.__id, other.__id));
  };
  Node.prototype.focus = function () { __qt_focus(this.__id); };
  Node.prototype.blur = function () { if (__qt_focused() === this.__id) __qt_blur(); };
  Node.prototype.hasChildNodes = function () { return this.childNodes.length > 0; };

  Object.defineProperties(Node.prototype, {
    nodeType: { get: function () { return __qt_node_type(this.__id); } },
    nodeName: {
      get: function () {
        var t = __qt_node_type(this.__id);
        if (t === 1) return String(__qt_tag(this.__id)).toUpperCase();
        if (t === 3) return '#text';
        if (t === 9) return '#document';
        return '#node';
      },
    },
    parentNode: { get: function () { var p = __qt_parent(this.__id); return p >= 0 ? __wrapNode(p) : null; } },
    parentElement: {
      get: function () {
        var p = __qt_parent(this.__id);
        if (p >= 0 && __qt_node_type(p) === 1) return __wrapNode(p);
        return null;
      },
    },
    childNodes: {
      get: function () {
        var ids = JSON.parse(__qt_children(this.__id));
        var out = [];
        for (var i = 0; i < ids.length; i++) out.push(__wrapNode(ids[i]));
        return out;
      },
    },
    children: {
      get: function () {
        var ids = JSON.parse(__qt_children(this.__id));
        var out = [];
        for (var i = 0; i < ids.length; i++) {
          if (__qt_node_type(ids[i]) === 1) out.push(__wrapNode(ids[i]));
        }
        return out;
      },
    },
    firstChild: {
      get: function () {
        var ids = JSON.parse(__qt_children(this.__id));
        return ids.length ? __wrapNode(ids[0]) : null;
      },
    },
    lastChild: {
      get: function () {
        var ids = JSON.parse(__qt_children(this.__id));
        return ids.length ? __wrapNode(ids[ids.length - 1]) : null;
      },
    },
    textContent: {
      get: function () { return __qt_get_text(this.__id); },
      set: function (value) { __qt_set_text(this.__id, value == null ? '' : String(value)); },
    },
    innerText: {
      get: function () { return __qt_get_text(this.__id); },
      set: function (value) { __qt_set_text(this.__id, value == null ? '' : String(value)); },
    },
  });

  function Element() {}
  Element.prototype = Object.create(Node.prototype);
  Element.prototype.constructor = Element;

  Element.prototype.getAttribute = function (name) {
    var v = __qt_get_attr(this.__id, String(name));
    return v === null || v === undefined ? null : String(v);
  };
  Element.prototype.setAttribute = function (name, value) {
    __qt_set_attr(this.__id, String(name), String(value));
  };
  Element.prototype.removeAttribute = function (name) {
    __qt_remove_attr(this.__id, String(name));
  };
  Element.prototype.hasAttribute = function (name) {
    return !!__qt_has_attr(this.__id, String(name));
  };
  Element.prototype.getAttributeNames = function () {
    return JSON.parse(__qt_attr_names(this.__id));
  };
  Element.prototype.querySelector = function (selector) {
    var id = __qt_query_first(this.__id, String(selector));
    return id >= 0 ? __wrapNode(id) : null;
  };
  Element.prototype.querySelectorAll = function (selector) {
    var ids = JSON.parse(__qt_query_all(this.__id, String(selector)));
    var out = [];
    for (var i = 0; i < ids.length; i++) out.push(__wrapNode(ids[i]));
    return out;
  };
  Element.prototype.matches = function (selector) {
    return !!__qt_matches(this.__id, String(selector));
  };
  Element.prototype.closest = function (selector) {
    var cur = this;
    while (cur && cur.__id !== 0) {
      if (cur.nodeType === 1 && cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  };
  Element.prototype.click = function () {
    this.dispatchEvent(new Event('click', { bubbles: true }));
  };
  Element.prototype.remove = function () { __qt_remove(this.__id); };

  Object.defineProperties(Element.prototype, {
    tagName: { get: function () { return String(__qt_tag(this.__id)).toUpperCase(); } },
    id: {
      get: function () { return __qt_get_attr(this.__id, 'id') || ''; },
      set: function (value) { __qt_set_attr(this.__id, 'id', String(value)); },
    },
    className: {
      get: function () { return __qt_get_attr(this.__id, 'class') || ''; },
      set: function (value) { __qt_set_attr(this.__id, 'class', String(value)); },
    },
    classList: { get: function () { return __classList(this); } },
    style: {
      get: function () {
        if (!this.__style) this.__style = __makeStyle(this);
        return this.__style;
      },
    },
    innerHTML: {
      get: function () { return __qt_inner_html(this.__id); },
      set: function (value) { __qt_set_inner_html(this.__id, value == null ? '' : String(value)); },
    },
    outerHTML: { get: function () { return __qt_outer_html(this.__id); } },
    value: {
      get: function () {
        var v = __qt_get_attr(this.__id, 'value');
        if (v !== null && v !== undefined) return String(v);
        if (this.tagName === 'TEXTAREA') return __qt_get_text(this.__id);
        return '';
      },
      set: function (value) { __qt_set_attr(this.__id, 'value', String(value)); },
    },
    disabled: {
      get: function () { return !!__qt_has_attr(this.__id, 'disabled'); },
      set: function (value) {
        if (value) __qt_set_attr(this.__id, 'disabled', '');
        else __qt_remove_attr(this.__id, 'disabled');
      },
    },
    checked: {
      get: function () { return !!__qt_has_attr(this.__id, 'checked'); },
      set: function (value) {
        if (value) __qt_set_attr(this.__id, 'checked', '');
        else __qt_remove_attr(this.__id, 'checked');
      },
    },
    type: {
      get: function () {
        var t = __qt_get_attr(this.__id, 'type');
        if (t) return String(t).toLowerCase();
        var tag = String(__qt_tag(this.__id));
        if (tag === 'button') return 'submit';
        if (tag === 'input') return 'text';
        return '';
      },
      set: function (value) { __qt_set_attr(this.__id, 'type', String(value)); },
    },
    href: {
      get: function () { return __qt_get_attr(this.__id, 'href') || ''; },
      set: function (value) { __qt_set_attr(this.__id, 'href', String(value)); },
    },
    dataset: {
      get: function () {
        var names = JSON.parse(__qt_attr_names(this.__id));
        var out = {};
        for (var i = 0; i < names.length; i++) {
          var n = names[i];
          if (n.slice(0, 5) !== 'data-') continue;
          var key = n.slice(5).replace(/-([a-z])/g, function (_m, c) { return c.toUpperCase(); });
          out[key] = __qt_get_attr(this.__id, n);
        }
        return out;
      },
    },
  });

  function Text() {}
  Text.prototype = Object.create(Node.prototype);
  Text.prototype.constructor = Text;
  Object.defineProperty(Text.prototype, 'data', {
    get: function () { return __qt_get_text(this.__id); },
    set: function (value) { __qt_set_text(this.__id, value == null ? '' : String(value)); },
  });

  function __wrapNode(id) {
    if (id === 0) return document;
    var cached = __nodes.get(id);
    if (cached) return cached;
    var type = __qt_node_type(id);
    var obj;
    if (type === 1) { obj = Object.create(Element.prototype); }
    else if (type === 3) { obj = Object.create(Text.prototype); }
    else { obj = Object.create(Node.prototype); }
    obj.__id = id;
    __nodes.set(id, obj);
    return obj;
  }

  // -------------------------------------------------------------------------
  // Timers
  // -------------------------------------------------------------------------

  function setTimeout(fn, delay) {
    if (typeof fn !== 'function') return 0;
    var id = ++__timerSeq;
    var args = Array.prototype.slice.call(arguments, 2);
    __timers.set(id, { fn: fn, args: args, repeat: false });
    if (!__qt_add_timer(id, Number(delay) || 0, 0)) {
      __timers.delete(id);
      return 0;
    }
    return id;
  }

  function setInterval(fn, delay) {
    if (typeof fn !== 'function') return 0;
    var id = ++__timerSeq;
    var args = Array.prototype.slice.call(arguments, 2);
    var ms = Number(delay) || 0;
    __timers.set(id, { fn: fn, args: args, repeat: true });
    if (!__qt_add_timer(id, ms, ms + 1)) {
      __timers.delete(id);
      return 0;
    }
    return id;
  }

  function clearTimeout(id) {
    var n = Number(id);
    __timers.delete(n);
    __qt_clear_timer(n);
  }

  function clearInterval(id) { clearTimeout(id); }

  function queueMicrotask(fn) {
    if (typeof fn !== 'function') return;
    Promise.resolve().then(function () {
      try { fn(); } catch (err) { __report(err); }
    });
  }

  // -------------------------------------------------------------------------
  // fetch and XMLHttpRequest (GET only, privacy-checked by the Rust host)
  // -------------------------------------------------------------------------

  function fetch(input, options) {
    var method = options && options.method ? String(options.method).toUpperCase() : 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      return Promise.reject(new Error('Only GET requests are supported.'));
    }
    return new Promise(function (resolve, reject) {
      var id;
      try {
        id = __startFetch(input, 'fetch');
      } catch (err) {
        reject(err);
        return;
      }
      __fetches.set(id, { resolve: resolve, reject: reject });
    });
  }

  function XMLHttpRequest() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.response = '';
    this.onreadystatechange = null;
    this.onload = null;
    this.onerror = null;
    this.__method = 'GET';
    this.__url = '';
    this.__listeners = {};
  }
  XMLHttpRequest.prototype.addEventListener = function (type, fn) {
    var list = this.__listeners[String(type)];
    if (!list) { list = []; this.__listeners[String(type)] = list; }
    if (list.indexOf(fn) < 0) list.push(fn);
  };
  XMLHttpRequest.prototype.removeEventListener = function (type, fn) {
    var list = this.__listeners[String(type)];
    if (!list) return;
    var at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  };
  XMLHttpRequest.prototype.__fire = function (type) {
    var ev = { type: type, target: this, currentTarget: this };
    var handler = this['on' + type];
    if (typeof handler === 'function') {
      try { handler.call(this, ev); } catch (err) { __report(err); }
    }
    var props = this[type];
    if (typeof props === 'function') {
      try { props.call(this, ev); } catch (err2) { __report(err2); }
    }
    var list = this.__listeners[type];
    if (!list) return;
    var copy = list.slice();
    for (var i = 0; i < copy.length; i++) {
      try { copy[i].call(this, ev); } catch (err3) { __report(err3); }
    }
  };
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__method = String(method || 'GET').toUpperCase();
    this.__url = String(url || '');
    this.readyState = 1;
    this.__fire('readystatechange');
  };
  XMLHttpRequest.prototype.send = function () {
    var self = this;
    if (this.__method !== 'GET') {
      this.__fail(new Error('Only GET requests are supported.'));
      return;
    }
    var id;
    try {
      id = __startFetch(this.__url, 'xhr');
    } catch (err) {
      this.__fail(err);
      return;
    }
    __fetches.set(id, { xhr: this });
  };
  XMLHttpRequest.prototype.__done = function (status, body) {
    this.status = status;
    this.responseText = body;
    this.response = body;
    this.readyState = 4;
    this.__fire('readystatechange');
    this.__fire('load');
  };
  XMLHttpRequest.prototype.__fail = function (err) {
    this.status = 0;
    this.readyState = 4;
    this.__fire('readystatechange');
    this.__fire('error');
    void err;
    void this;
  };
  XMLHttpRequest.prototype.abort = function () { this.readyState = 0; };

  // -------------------------------------------------------------------------
  // document and window
  // -------------------------------------------------------------------------

  var document = Object.create(Node.prototype);
  document.__id = 0;
  document.constructor = Document;

  function Document() {}

  document.getElementById = function (id) {
    var el = __qt_get_id(0, String(id));
    return el >= 0 ? __wrapNode(el) : null;
  };
  document.querySelector = function (selector) {
    var el = __qt_query_first(0, String(selector));
    return el >= 0 ? __wrapNode(el) : null;
  };
  document.querySelectorAll = function (selector) {
    var ids = JSON.parse(__qt_query_all(0, String(selector)));
    var out = [];
    for (var i = 0; i < ids.length; i++) out.push(__wrapNode(ids[i]));
    return out;
  };
  document.createElement = function (tag) {
    var id = __qt_create_element(String(tag));
    if (id < 0) throw new Error('DOM node limit reached');
    var el = __wrapNode(id);
    return el;
  };
  document.createTextNode = function (text) {
    var id = __qt_create_text(String(text == null ? '' : text));
    if (id < 0) throw new Error('DOM node limit reached');
    return __wrapNode(id);
  };
  document.createComment = function (text) {
    var id = __qt_create_comment(String(text == null ? '' : text));
    if (id < 0) throw new Error('DOM node limit reached');
    return __wrapNode(id);
  };
  document.addEventListener = function (type, fn, options) { __listen('n0', type, fn, options); };
  document.removeEventListener = function (type, fn, options) { __unlisten('n0', type, fn, options); };
  Object.defineProperties(document, {
    documentElement: {
      get: function () {
        var id = __qt_document_element();
        return id >= 0 ? __wrapNode(id) : null;
      },
    },
    head: {
      get: function () {
        var id = __qt_head();
        return id >= 0 ? __wrapNode(id) : null;
      },
    },
    body: {
      get: function () {
        var id = __qt_body();
        return id >= 0 ? __wrapNode(id) : null;
      },
    },
    title: {
      get: function () { return __qt_get_title(); },
      set: function (value) { __qt_set_title(value == null ? '' : String(value)); },
    },
    readyState: { get: function () { return 'complete'; } },
    URL: { get: function () { return __qt_base_url(); } },
  });

  var window = globalThis;
  window.window = window;
  window.self = window;
  window.globalThis = window;
  window.document = document;
  window.Node = Node;
  window.Element = Element;
  window.Text = Text;
  window.Document = Document;
  window.Event = Event;
  window.CustomEvent = CustomEvent;
  window.addEventListener = function (type, fn, options) { __listen('window', type, fn, options); };
  window.removeEventListener = function (type, fn, options) { __unlisten('window', type, fn, options); };
  window.setTimeout = setTimeout;
  window.clearTimeout = clearTimeout;
  window.setInterval = setInterval;
  window.clearInterval = clearInterval;
  window.queueMicrotask = queueMicrotask;
  window.fetch = fetch;
  window.XMLHttpRequest = XMLHttpRequest;
  window.location = {
    href: __qt_base_url(),
    toString: function () { return this.href; },
  };
  window.console = {
    log: function () { __qt_log('log', Array.prototype.slice.call(arguments).join(' ')); },
    info: function () { __qt_log('info', Array.prototype.slice.call(arguments).join(' ')); },
    warn: function () { __qt_log('warn', Array.prototype.slice.call(arguments).join(' ')); },
    error: function () { __qt_log('error', Array.prototype.slice.call(arguments).join(' ')); },
  };
  window.alert = function () {};
  window.__qt_dispatch = __qt_dispatch_impl;
  window.__qt_fire_timer = __qt_fire_timer;
  window.__qt_fetch_done = __qt_fetch_done;
})();
