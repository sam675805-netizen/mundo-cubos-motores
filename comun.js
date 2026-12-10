/* Prueba de motores - piezas comunes: mates de reajuste, HUD tactil, estados.
   Los clips vienen de captura de movimiento real (CMU Graphics Lab Motion Capture Database,
   mocap.cs.cmu.edu) convertidos de BVH. El personaje es el avatar del juego (jugador.glb). */
window.DEMO = {
  GLB: 'https://sam675805-netizen.github.io/mundo-cubos/sam-avatar/models/jugador.glb',
  ORDEN: ['quieto', 'caminar', 'correr', 'saltar', 'agachado', 'acostado'],
  ETIQUETA: { quieto: 'Quieto', caminar: 'Caminando', correr: 'Corriendo', saltar: 'En el aire', agachado: 'Agachado', acostado: 'Acostado' }
};

/* ---------- cuaterniones [x,y,z,w] ---------- */
var Q = {
  mul: function (a, b) {
    return [
      a[3]*b[0] + a[0]*b[3] + a[1]*b[2] - a[2]*b[1],
      a[3]*b[1] - a[0]*b[2] + a[1]*b[3] + a[2]*b[0],
      a[3]*b[2] + a[0]*b[1] - a[1]*b[0] + a[2]*b[3],
      a[3]*b[3] - a[0]*b[0] - a[1]*b[1] - a[2]*b[2]
    ];
  },
  inv: function (q) { return [-q[0], -q[1], -q[2], q[3]]; },
  ident: [0, 0, 0, 1],
  slerp: function (a, b, t) {
    var d = a[0]*b[0] + a[1]*b[1] + a[2]*b[2] + a[3]*b[3];
    var bb = d < 0 ? [-b[0], -b[1], -b[2], -b[3]] : b;
    d = Math.abs(d);
    var k = d > 0.9995 ? 0 : Math.acos(Math.min(1, d)), s = Math.sin(k);
    if (k < 1e-6) return a.slice();
    var w1 = Math.sin((1 - t) * k) / s, w2 = Math.sin(t * k) / s;
    return [a[0]*w1 + bb[0]*w2, a[1]*w1 + bb[1]*w2, a[2]*w1 + bb[2]*w2, a[3]*w1 + bb[3]*w2];
  }
};

/* ---------- reajuste escrito a mano ----------
   Es lo que hay que escribir cuando el motor no trae reajuste: se toma el cambio de
   orientacion en el mundo de cada hueso respecto a su pose de reposo y se aplica al
   hueso equivalente del personaje. ~40 lineas utiles. */
function Reajuste(clip) {
  this.clip = clip;
  this.fps = clip.fps;
  this.n = clip.frames;
  this.porNombre = {};
  this.orden = [];
  this.hijos = {};
  var self = this;
  clip.joints.forEach(function (j) {
    self.porNombre[j.n] = j;
    self.hijos[j.n] = [];
  });
  clip.joints.forEach(function (j) {
    var p = self.padre(j.n);
    if (p) self.hijos[p].push(j.n);
  });
  var raiz = clip.joints.filter(function (j) { return !self.padre(j.n); }).map(function (j) { return j.n; });
  var cola = raiz.slice();
  while (cola.length) {
    var n = cola.shift();
    self.orden.push(n);
    cola = cola.concat(self.hijos[n] || []);
  }
  this.raiz = raiz[0];
  this.hips0 = (this.porNombre[this.raiz].p || [[0, 0, 0]])[0];
}
Reajuste.prototype.padre = function (n) {
  var j = this.porNombre[n];
  return j ? (j.pa || null) : null;
};
Reajuste.prototype.muestra = function (t) {
  var f = (t * this.fps) % this.n;
  var i0 = Math.floor(f), i1 = (i0 + 1) % this.n, a = f - i0;
  var qs = {}, hips = null;
  for (var k = 0; k < this.orden.length; k++) {
    var n = this.orden[k], j = this.porNombre[n];
    var q = Q.slerp(j.r[i0], j.r[i1], a);
    var p = this.padre(n);
    qs[n] = p ? Q.mul(qs[p], q) : q;
    if (j.p) {
      var p0 = j.p[i0], p1 = j.p[i1];
      hips = [p0[0] + (p1[0] - p0[0]) * a, p0[1] + (p1[1] - p0[1]) * a, p0[2] + (p1[2] - p0[2]) * a];
    }
  }
  return { qs: qs, hips: hips };
};
/* locales del personaje: q_local = inv(qs_padre * reposo_padre) * (qs * reposo) */
Reajuste.prototype.locales = function (t, reposoMundo) {
  var m = this.muestra(t), out = {};
  for (var k = 0; k < this.orden.length; k++) {
    var n = this.orden[k], p = this.padre(n);
    var qsP = p ? m.qs[p] : Q.ident, qtP = p ? reposoMundo[p] : Q.ident;
    var qt = reposoMundo[n];
    if (!qt) continue;
    out[n] = Q.mul(Q.inv(Q.mul(qsP, qtP)), Q.mul(m.qs[n], qt));
  }
  return { locales: out, hips: m.hips };
};

/* ---------- reposo del personaje a partir de sus huesos ---------- */
function reposoDesdeHuesos(huesos) {
  // huesos: { nombre: {padre, quat} } -> mundo
  var mundo = {};
  function calc(n) {
    if (mundo[n]) return mundo[n];
    var h = huesos[n];
    if (!h) return Q.ident;
    var p = h.padre && huesos[h.padre] ? calc(h.padre) : Q.ident;
    mundo[n] = Q.mul(p, h.quat);
    return mundo[n];
  }
  Object.keys(huesos).forEach(calc);
  return mundo;
}

/* ---------- apoyo en el suelo ----------
   Los clips traen la cadera a su altura real, pero el cuerpo puede quedar hundido o flotando
   unos centimetros. Se mide el hueso mas bajo (con un radio por hueso) y se sube o baja la raiz. */
var RADIOS = {
  Hips: 0.13, Spine: 0.13, Spine1: 0.13, Spine2: 0.12, Neck: 0.07, Neck2: 0.08, Head: 0.12,
  LeftShoulder: 0.06, LeftArm: 0.055, LeftForeArm: 0.045, LeftHand: 0.04,
  RightShoulder: 0.06, RightArm: 0.055, RightForeArm: 0.045, RightHand: 0.04,
  LeftUpLeg: 0.09, LeftLeg: 0.07, LeftFoot: 0.055, LeftToeBase: 0.035,
  RightUpLeg: 0.09, RightLeg: 0.07, RightFoot: 0.055, RightToeBase: 0.035
};
function alturaSuelo(puntos) {
  var min = Infinity;
  for (var i = 0; i < puntos.length; i++) {
    var p = puntos[i], r = RADIOS[p.n];
    if (r === undefined) continue;
    if (p.y - r < min) min = p.y - r;
  }
  return isFinite(min) ? min : 0;
}

/* ---------- HUD y controles tactiles ---------- */
function HUD(estados, alCambiar, alMover) {
  var self = this;
  this.estado = 'quieto';
  this.joy = { x: 0, y: 0, activo: false };
  var cont = document.createElement('div');
  cont.id = 'hud';
  cont.innerHTML =
    '<div id="barra"><span id="motor"></span><span id="estadoTxt">Quieto</span></div>' +
    '<div id="joyBase"><div id="joyPomo"></div></div>' +
    '<div id="botones"></div>';
  document.body.appendChild(cont);
  var base = cont.querySelector('#joyBase'), pomo = cont.querySelector('#joyPomo');
  var r = 58;
  function mover(ev) {
    var rect = base.getBoundingClientRect();
    var cx = rect.left + rect.width / 2, cy = rect.top + rect.height / 2;
    var p = ev.touches ? ev.touches[0] : ev;
    var dx = p.clientX - cx, dy = p.clientY - cy;
    var d = Math.hypot(dx, dy), k = Math.min(1, d / r);
    var ang = Math.atan2(dy, dx);
    self.joy.x = Math.cos(ang) * k; self.joy.y = Math.sin(ang) * k;
    pomo.style.transform = 'translate(' + (self.joy.x * r) + 'px,' + (self.joy.y * r) + 'px)';
    if (alMover) alMover(self.joy);
  }
  function soltar() {
    self.joy.x = 0; self.joy.y = 0; pomo.style.transform = 'translate(0,0)';
    if (alMover) alMover(self.joy);
  }
  base.addEventListener('pointerdown', function (e) { base.setPointerCapture(e.pointerId); mover(e); });
  base.addEventListener('pointermove', function (e) { if (e.buttons) mover(e); });
  base.addEventListener('pointerup', soltar);
  base.addEventListener('pointercancel', soltar);
  var caja = cont.querySelector('#botones');
  estados.forEach(function (n) {
    var b = document.createElement('button');
    b.textContent = DEMO.ETIQUETA[n] || n;
    b.dataset.estado = n;
    b.className = 'btn';
    b.addEventListener('click', function () { self.poner(n); if (alCambiar) alCambiar(n); });
    caja.appendChild(b);
  });
  this.poner = function (n) {
    self.estado = n;
    document.getElementById('estadoTxt').textContent = DEMO.ETIQUETA[n] || n;
    Array.prototype.forEach.call(caja.children, function (b) {
      b.classList.toggle('sel', b.dataset.estado === n);
    });
  };
  this.motor = function (txt) { document.getElementById('motor').textContent = txt; };
  return this;
}

function params() {
  var p = new URLSearchParams(location.search);
  return {
    estado: p.get('estado'),
    t: parseFloat(p.get('t') || '1.2'),
    pausa: p.get('pausa') === '1',
    cam: p.get('cam')
  };
}

function cargando(txt) {
  var d = document.getElementById('cargando');
  if (!d) {
    d = document.createElement('div'); d.id = 'cargando'; document.body.appendChild(d);
  }
  d.textContent = txt || '';
  d.style.display = txt ? 'flex' : 'none';
}
