/**
 * Tree Visualization Engine (SVG + Pan/Zoom + Minimap)
 * Modes:
 *  - 'focus': MyHeritage-style Family & Pedigree view (coupled ancestors up, siblings + spouses & cousins across, descendants down)
 *  - 'fan': Interactive Ancestor Fan Chart (180°, 220°, 360°; 3-10 generations)
 *  - 'full': Full Genealogical Tree layout of all individuals & families
 */

window.TreeEngine = (function () {
  const CARD_W = 216;
  const CARD_H = 84;
  const COMPACT_W = 170;
  const COMPACT_H = 64;
  const LEVEL_GAP_Y = 156;
  const SIBLING_GAP_X = 34;
  const SPOUSE_GAP_X = 68;

  let _measureCtx = null;
  function measureTextWidth(text, fontSize, fontWeight = 600) {
    if (!text) return 0;
    if (!_measureCtx) {
      const c = document.createElement("canvas");
      _measureCtx = c.getContext("2d");
    }
    _measureCtx.font = `${fontWeight} ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    return _measureCtx.measureText(text).width;
  }

  function splitNameTwoLines(person, fullName) {
    const given = (person?.givenName || "").trim();
    const surname = (person?.surname || "").trim();
    if (given && surname) return [given, surname];
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts.length <= 1) return [fullName];
    let bestIdx = 1;
    let bestDiff = Infinity;
    for (let i = 1; i < parts.length; i++) {
      const l1 = parts.slice(0, i).join(" ");
      const l2 = parts.slice(i).join(" ");
      const diff = Math.abs(l1.length - l2.length);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return [parts.slice(0, bestIdx).join(" "), parts.slice(bestIdx).join(" ")];
  }

  function escapeXml(unsafe) {
    if (!unsafe) return "";
    return String(unsafe)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  const GEDCOM_MODIFIERS_IT = {
    ABT: "circa",
    ABOUT: "circa",
    EST: "stimato",
    CAL: "calcolato",
    BEF: "prima del",
    BEFORE: "prima del",
    AFT: "dopo il",
    AFTER: "dopo il",
    FROM: "dal",
    TO: "al",
    BET: "tra",
    AND: "e",
  };

  const GEDCOM_MONTHS_IT = {
    JAN: "gen",
    FEB: "feb",
    MAR: "mar",
    APR: "apr",
    MAY: "mag",
    JUN: "giu",
    JUL: "lug",
    AUG: "ago",
    SEP: "set",
    OCT: "ott",
    NOV: "nov",
    DEC: "dic",
  };

  function localizeDateDisplay(str) {
    if (!str) return "";
    return String(str)
      .trim()
      .split(/\s+/)
      .map((tok) => {
        const up = tok.toUpperCase();
        if (GEDCOM_MODIFIERS_IT[up]) return GEDCOM_MODIFIERS_IT[up];
        if (GEDCOM_MONTHS_IT[up]) return GEDCOM_MONTHS_IT[up];
        return tok.toLowerCase();
      })
      .join(" ");
  }

  function isPersonDeceased(p) {
    if (!p) return false;
    if (p.isDeceased) return true;
    if (p.birth?.year && Number(p.birth.year) < 1900) return true;
    if (p.death?.date || p.death?.year || p.burial?.date || p.burial?.year) return true;
    return false;
  }

  function getLifeYears(p) {
    if (!p) return "";
    const deceased = isPersonDeceased(p);
    const b = localizeDateDisplay(p.birth?.dateDisplay || p.birth?.date || (p.birth?.year ? String(p.birth.year) : ""));
    const d = localizeDateDisplay(p.death?.dateDisplay || p.death?.date || (p.death?.year ? String(p.death.year) : ""));
    if (p.birth?.year && p.death?.year) return `${p.birth.year} – ${p.death.year}`;
    if (b && d) return `${b} – ${d}`;
    if (b && !deceased) return `* ${b}`;
    if (b && deceased) return `* ${b} – †`;
    if (d) return `† ${d}`;
    return "";
  }

  function getInitials(p) {
    if (!p) return "?";
    const g = (p.givenName || "").trim();
    const s = (p.surname || "").trim();
    const i1 = g ? g[0].toUpperCase() : "";
    const i2 = s ? s[0].toUpperCase() : "";
    return i1 + i2 || "?";
  }

  function getDefaultAvatarUrl(sex) {
    const suffix = document.documentElement.getAttribute("data-theme") === "light" ? "-light" : "";
    if (sex === "M") return `/img/avatar-male${suffix}.png`;
    if (sex === "F") return `/img/avatar-female${suffix}.png`;
    return `/img/avatar-unknown${suffix}.png`;
  }

  /**
   * Builds an SVG path with smooth rounded corners from a parent union drop point
   * (midX, startY) via a horizontal bus at busY to a child target (childX, endY).
   */
  function buildRoundedDropPath(startX, startY, busY, endX, endY, radius = 12) {
    const dx = endX - startX;
    if (Math.abs(dx) < 2) {
      return `M ${startX} ${startY} L ${endX} ${endY}`;
    }
    const dir = dx > 0 ? 1 : -1;
    const r = Math.min(radius, Math.abs(dx) / 2, Math.abs(busY - startY) / 2, Math.abs(endY - busY) / 2);
    return [
      `M ${startX} ${startY}`,
      `L ${startX} ${busY - r}`,
      `Q ${startX} ${busY} ${startX + dir * r} ${busY}`,
      `L ${endX - dir * r} ${busY}`,
      `Q ${endX} ${busY} ${endX} ${busY + r}`,
      `L ${endX} ${endY}`,
    ].join(" ");
  }

  class Visualizer {
    constructor(containerEl, minimapEl, callbacks) {
      this.container = containerEl;
      this.minimap = minimapEl;
      this.callbacks = callbacks || {};

      this.tree = null;
      this.mode = "focus"; // 'focus' | 'fan' | 'branches' | 'full'
      this.focusPersonId = null;
      this.selectedPersonId = null;

      // Options
      this.ancestorGens = 4;
      this.descendantGens = 4;
      this.showSiblings = true;
      this.compactCards = false;
      this.fanAngle = 220; // 180, 220, 360
      this.fanGens = 5;
      this.fanFullColor = true;
      this.surnameFilter = "";
      this.showCrossLinks = true;
      this.readOnly = false;

      // Kinship path highlight state
      this.kinshipHighlight = null;

      // Viewport transform
      this.scale = 1;
      this.tx = 0;
      this.ty = 0;
      this.isPanning = false;
      this.panStartX = 0;
      this.panStartY = 0;

      // Computed layout bounds & node positions
      this.nodePositions = new Map(); // personId -> { x, y, w, h }
      this.bounds = { minX: -500, maxX: 500, minY: -400, maxY: 400 };

      this._initDOM();
      this._bindEvents();
    }

    _initDOM() {
      this.container.innerHTML = "";
      this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      this.svg.setAttribute("class", "tree-svg");
      this.svg.setAttribute("width", "100%");
      this.svg.setAttribute("height", "100%");

      const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
      defs.innerHTML = `
        <filter id="card-shadow" x="-15%" y="-15%" width="130%" height="145%">
          <feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#000000" flood-opacity="0.18" />
        </filter>
        <filter id="glow-highlight" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="5" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
        <linearGradient id="kinship-grad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#f59e0b" />
          <stop offset="50%" stop-color="#ec4899" />
          <stop offset="100%" stop-color="#8b5cf6" />
        </linearGradient>
      `;
      this.svg.appendChild(defs);

      this.viewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
      this.viewport.setAttribute("class", "tree-viewport");
      this.svg.appendChild(this.viewport);

      this.linksLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
      this.linksLayer.setAttribute("class", "tree-links-layer");
      this.viewport.appendChild(this.linksLayer);

      this.kinshipLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
      this.kinshipLayer.setAttribute("class", "tree-kinship-layer");
      this.viewport.appendChild(this.kinshipLayer);

      this.nodesLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
      this.nodesLayer.setAttribute("class", "tree-nodes-layer");
      this.viewport.appendChild(this.nodesLayer);

      this.badgesLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
      this.badgesLayer.setAttribute("class", "tree-badges-layer");
      this.viewport.appendChild(this.badgesLayer);

      this.container.appendChild(this.svg);

      this.fanTooltip = document.createElement("div");
      this.fanTooltip.className = "fan-tooltip";
      this.fanTooltip.setAttribute("aria-hidden", "true");
      this.container.appendChild(this.fanTooltip);
    }

    _showFanTooltip(e, fullName, years, gen) {
      if (!this.fanTooltip || this.isPanning) return;
      this.fanTooltip.innerHTML = `
        <div class="fan-tooltip-header">
          <span class="fan-tooltip-name">${escapeXml(fullName)}</span>
          <span class="fan-tooltip-gen">Gen. ${gen}</span>
        </div>
        ${years ? `<div class="fan-tooltip-years">${escapeXml(years)}</div>` : ""}
      `;
      this.fanTooltip.classList.add("visible");
      this._positionFanTooltip(e);
    }

    _positionFanTooltip(e) {
      if (!this.fanTooltip || !this.fanTooltip.classList.contains("visible")) return;
      const rect = this.container.getBoundingClientRect();
      const ttW = this.fanTooltip.offsetWidth || 180;
      const ttH = this.fanTooltip.offsetHeight || 48;
      let left = e.clientX - rect.left + 14;
      let top = e.clientY - rect.top - ttH - 10;
      if (left + ttW > rect.width - 10) {
        left = e.clientX - rect.left - ttW - 14;
      }
      if (left < 10) left = 10;
      if (top < 10) {
        top = e.clientY - rect.top + 16;
      }
      this.fanTooltip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    }

    _hideFanTooltip() {
      if (this.fanTooltip) {
        this.fanTooltip.classList.remove("visible");
      }
    }

    _bindEvents() {
      this.svg.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        this.panMoved = false;
        if (e.target.closest(".node-action-btn")) return;
        this.isPanning = true;
        this.panStartX = e.clientX - this.tx;
        this.panStartY = e.clientY - this.ty;
        this.svg.classList.add("panning");
      });

      window.addEventListener("mousemove", (e) => {
        if (!this.isPanning) return;
        const dx = e.clientX - this.panStartX - this.tx;
        const dy = e.clientY - this.panStartY - this.ty;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          this.panMoved = true;
          this._hideFanTooltip();
        }
        this.tx = e.clientX - this.panStartX;
        this.ty = e.clientY - this.panStartY;
        this._applyTransform();
      });

      window.addEventListener("mouseup", () => {
        if (this.isPanning) {
          this.isPanning = false;
          this.svg.classList.remove("panning");
        }
      });

      let lastTouchDist = null;
      let lastTouchMidX = 0;
      let lastTouchMidY = 0;
      let touchStartClientX = 0;
      let touchStartClientY = 0;

      // Prevent iOS Safari proprietary pinch-zoom gestures on the SVG canvas
      this.svg.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
      this.svg.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false });

      this.svg.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length === 1) {
            this.panMoved = false;
            if (e.target.closest(".node-action-btn")) return;
            this.isPanning = true;
            touchStartClientX = e.touches[0].clientX;
            touchStartClientY = e.touches[0].clientY;
            this.panStartX = touchStartClientX - this.tx;
            this.panStartY = touchStartClientY - this.ty;
          } else if (e.touches.length === 2) {
            e.preventDefault();
            this.isPanning = false;
            this.panMoved = true;
            this._hideFanTooltip();
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            lastTouchDist = Math.hypot(dx, dy);
            lastTouchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            lastTouchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
          }
        },
        { passive: false }
      );

      this.svg.addEventListener(
        "touchmove",
        (e) => {
          if (e.touches.length === 1 && this.isPanning) {
            e.preventDefault();
            const moveDist = Math.hypot(
              e.touches[0].clientX - touchStartClientX,
              e.touches[0].clientY - touchStartClientY
            );
            if (moveDist > 6) {
              this.panMoved = true;
              this._hideFanTooltip();
            }
            this.tx = e.touches[0].clientX - this.panStartX;
            this.ty = e.touches[0].clientY - this.panStartY;
            this._applyTransform();
          } else if (e.touches.length === 2 && lastTouchDist) {
            e.preventDefault();
            const dx = e.touches[0].clientX - e.touches[1].clientX;
            const dy = e.touches[0].clientY - e.touches[1].clientY;
            const dist = Math.hypot(dx, dy);
            const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
            const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;

            // Pan along with the 2-finger midpoint
            this.tx += midX - lastTouchMidX;
            this.ty += midY - lastTouchMidY;
            lastTouchMidX = midX;
            lastTouchMidY = midY;

            const factor = dist / lastTouchDist;
            lastTouchDist = dist;
            const rect = this.svg.getBoundingClientRect();
            const cx = midX - rect.left;
            const cy = midY - rect.top;
            this.zoomAtPoint(factor, cx, cy);
          }
        },
        { passive: false }
      );

      const handleTouchEnd = (e) => {
        if (e.touches.length === 1) {
          // Transition smoothly from 2-finger pinch back to 1-finger pan without jumping
          this.isPanning = true;
          this.panMoved = true;
          lastTouchDist = null;
          this.panStartX = e.touches[0].clientX - this.tx;
          this.panStartY = e.touches[0].clientY - this.ty;
        } else if (e.touches.length === 0) {
          this.isPanning = false;
          lastTouchDist = null;
        }
      };

      this.svg.addEventListener("touchend", handleTouchEnd);
      this.svg.addEventListener("touchcancel", handleTouchEnd);

      this.svg.addEventListener(
        "wheel",
        (e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.12 : 0.89;
          const rect = this.svg.getBoundingClientRect();
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          this.zoomAtPoint(factor, cx, cy);
        },
        { passive: false }
      );
    }

    zoomAtPoint(factor, clientX, clientY) {
      const nextScale = Math.min(5.0, Math.max(0.025, this.scale * factor));
      const actualFactor = nextScale / this.scale;
      this.tx = clientX - (clientX - this.tx) * actualFactor;
      this.ty = clientY - (clientY - this.ty) * actualFactor;
      this.scale = nextScale;
      this._applyTransform();
    }

    zoomBy(factor) {
      const rect = this.container.getBoundingClientRect();
      this.zoomAtPoint(factor, rect.width / 2, rect.height / 2);
    }

    _applyTransform(animate = false) {
      if (animate) {
        this.viewport.style.transition = "transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)";
        setTimeout(() => {
          if (this.viewport) this.viewport.style.transition = "";
        }, 450);
      } else {
        this.viewport.style.transition = "";
      }
      this.viewport.setAttribute(
        "transform",
        `translate(${this.tx.toFixed(1)}, ${this.ty.toFixed(1)}) scale(${this.scale.toFixed(4)})`
      );
      this._updateMinimap();
      if (this.callbacks.onZoomChange) {
        this.callbacks.onZoomChange(Math.round(this.scale * 100));
      }
    }

    centerOnCoords(x, y, targetScale = null, animate = true) {
      const rect = this.container.getBoundingClientRect();
      if (targetScale !== null) {
        this.scale = Math.min(2.5, Math.max(0.025, targetScale));
      }
      this.tx = rect.width / 2 - x * this.scale;
      this.ty = rect.height / 2 - y * this.scale;
      this._applyTransform(animate);
    }

    centerOnPerson(personId, targetScale = null, animate = true) {
      const pos = this.nodePositions.get(personId);
      if (pos) {
        this.centerOnCoords(pos.x, pos.y, targetScale, animate);
        return true;
      }
      return false;
    }

    fitToScreen(padding = 70, animate = true) {
      const rect = this.container.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const bw = Math.max(300, this.bounds.maxX - this.bounds.minX);
      const bh = Math.max(300, this.bounds.maxY - this.bounds.minY);
      const scaleX = (rect.width - padding * 2) / bw;
      const scaleY = (rect.height - padding * 2) / bh;
      this.scale = Math.min(1.25, Math.max(0.025, Math.min(scaleX, scaleY)));
      const cx = (this.bounds.minX + this.bounds.maxX) / 2;
      const cy = (this.bounds.minY + this.bounds.maxY) / 2;
      this.tx = rect.width / 2 - cx * this.scale;
      this.ty = rect.height / 2 - cy * this.scale;
      this._applyTransform(animate);
    }

    fitToPeople(personIds, animate = true) {
      const coords = personIds.map((id) => this.nodePositions.get(id)).filter(Boolean);
      if (coords.length === 0) return;
      let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
      for (const c of coords) {
        minX = Math.min(minX, c.x - CARD_W);
        maxX = Math.max(maxX, c.x + CARD_W);
        minY = Math.min(minY, c.y - CARD_H);
        maxY = Math.max(maxY, c.y + CARD_H);
      }
      const rect = this.container.getBoundingClientRect();
      const bw = Math.max(400, maxX - minX);
      const bh = Math.max(300, maxY - minY);
      const scaleX = (rect.width - 140) / bw;
      const scaleY = (rect.height - 140) / bh;
      this.scale = Math.min(1.15, Math.max(0.15, Math.min(scaleX, scaleY)));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      this.tx = rect.width / 2 - cx * this.scale;
      this.ty = rect.height / 2 - cy * this.scale;
      this._applyTransform(animate);
    }

    setData(tree, focusPersonId = null) {
      if (tree && tree.individuals) {
        for (const p of Object.values(tree.individuals)) {
          if (!p.fullName) {
            p.fullName = [p.givenName, p.surname].filter(Boolean).join(" ").trim() || "Sconosciuto";
          }
        }
      }
      this.tree = tree;
      if (focusPersonId && tree.individuals[focusPersonId]) {
        this.focusPersonId = focusPersonId;
      } else if (!this.focusPersonId || !tree.individuals[this.focusPersonId]) {
        this.focusPersonId = tree.meta?.defaultPersonId || Object.keys(tree.individuals)[0] || null;
      }
      this.render(true);
    }

    setKinshipHighlight(kinshipResult) {
      if (!kinshipResult || !kinshipResult.found) {
        this.kinshipHighlight = null;
      } else {
        this.kinshipHighlight = {
          personIds: new Set(kinshipResult.personIds || []),
          familyIds: new Set(kinshipResult.familyIds || []),
          orderedIds: (kinshipResult.steps || []).map((s) => s.personId),
          commonAncestorIds: new Set(kinshipResult.commonAncestorIds || []),
          rawSteps: kinshipResult.rawSteps || [],
        };

        if (this.mode === "focus" || this.mode === "fan") {
          const allVisible = (kinshipResult.personIds || []).every((id) => this.nodePositions.has(id));
          if (!allVisible) {
            this.mode = "full";
            if (this.callbacks.onModeAutoSwitch) {
              this.callbacks.onModeAutoSwitch("full");
            }
          }
        }
      }
      this.render(false);
      if (this.kinshipHighlight) {
        this.fitToPeople(Array.from(this.kinshipHighlight.personIds), true);
      }
    }

    render(autoCenter = false) {
      if (!this.tree || !this.tree.individuals) return;
      this.linksLayer.innerHTML = "";
      this.kinshipLayer.innerHTML = "";
      this.nodesLayer.innerHTML = "";
      if (this.badgesLayer) this.badgesLayer.innerHTML = "";
      this.nodePositions.clear();
      this._hideFanTooltip();

      if (this.mode === "fan") {
        this._renderFanChart();
        if (autoCenter) {
          this.fitToScreen(50, false);
        } else {
          this._updateMinimap();
        }
        return;
      }

      if (this.mode === "focus") {
        this._renderFocusTree();
      } else if (this.mode === "branches") {
        this._renderBranchesTree();
      } else if (this.mode === "patrilineal" || this.mode === "matrilineal") {
        this._renderLineageTree(this.mode);
      } else {
        this._renderFullTree();
      }

      this._drawKinshipOverlay();

      if (autoCenter) {
        if (this.mode === "focus" && this.focusPersonId && this.nodePositions.has(this.focusPersonId)) {
          this.centerOnPerson(this.focusPersonId, 0.88, false);
        } else if (this.mode === "full" && this.focusPersonId && this.nodePositions.has(this.focusPersonId)) {
          this.centerOnPerson(this.focusPersonId, 0.36, false);
        } else {
          this.fitToScreen(70, false);
        }
      } else {
        this._updateMinimap();
      }
    }

    // =========================================================================
    // 1B. DIRECT BLOODLINE VIEW (PATRILINEAL / MATRILINEAL)
    //     Pure vertical direct ascendant chain:
    //       - patrilineal: person -> father -> father's father -> ...
    //       - matrilineal: person -> mother -> mother's mother -> ...
    // =========================================================================
    _renderLineageTree(lineageType) {
      const focusId = this.focusPersonId;
      if (!focusId || !this.tree.individuals[focusId]) return;

      const isPatri = lineageType === "patrilineal";
      const themeCls = isPatri ? "patri" : "matri";
      const accentColor = isPatri ? "#06b6d4" : "#fb7185";
      const cardW = this.compactCards ? COMPACT_W : CARD_W;
      const cardH = this.compactCards ? COMPACT_H : CARD_H;
      const stepY = cardH + (this.compactCards ? 52 : 64);

      // Walk strictly up the direct paternal or maternal line
      const chainUp = [];
      const visited = new Set();
      let currId = focusId;
      while (currId && this.tree.individuals[currId] && !visited.has(currId)) {
        visited.add(currId);
        chainUp.push(currId);
        const curr = this.tree.individuals[currId];
        let nextParentId = null;
        for (const fid of curr.famc || []) {
          const fam = this.tree.families[fid];
          if (!fam) continue;
          const cand = isPatri ? fam.husband : fam.wife;
          if (cand && this.tree.individuals[cand] && !visited.has(cand)) {
            nextParentId = cand;
            break;
          }
        }
        currId = nextParentId;
      }

      // Order top-to-bottom: earliest known ancestor at top, focused person at bottom
      const chain = chainUp.slice().reverse();
      const total = chain.length;
      const focusPerson = this.tree.individuals[focusId];

      const getRoleLabel = (distFromFocus) => {
        if (distFromFocus === 0) return "Persona";
        if (distFromFocus === 1) return isPatri ? "Padre" : "Madre";
        if (distFromFocus === 2) return isPatri ? "Nonno" : "Nonna";
        if (distFromFocus === 3) return isPatri ? "Bisnonno" : "Bisnonna";
        if (distFromFocus === 4) return isPatri ? "Trisavolo" : "Trisavola";
        return isPatri ? `${distFromFocus - 2}° Avo` : `${distFromFocus - 2}ª Ava`;
      };

      const nodes = [];
      const linkChunks = [];
      const badgeChunks = [];

      // Header above earliest ancestor
      const titleText = `${isPatri ? "♂ Linea Patriarcale" : "♀ Linea Matriarcale"} · ${focusPerson.fullName}`;
      const subText =
        total === 1
          ? `Nessun${isPatri ? " padre" : "a madre"} registrat${isPatri ? "o" : "a"} nell'albero`
          : `${total} generazioni in linea diretta ${isPatri ? "maschile (padre → padre)" : "femminile (madre → madre)"}`;

      badgeChunks.push(`
        <g class="lineage-header" transform="translate(0, ${-cardH / 2 - 46})">
          <text x="0" y="0" text-anchor="middle" class="lineage-header-title">${escapeXml(titleText)}</text>
          <text x="0" y="18" text-anchor="middle" class="lineage-header-sub">${escapeXml(subText)}</text>
        </g>
      `);

      for (let i = 0; i < total; i++) {
        const pid = chain[i];
        const y = i * stepY;
        const dist = total - 1 - i;
        nodes.push({ id: pid, x: 0, y, w: cardW, h: cardH });
        this.nodePositions.set(pid, { x: 0, y, w: cardW, h: cardH });

        // Generation role pill to the left of each card
        const role = getRoleLabel(dist);
        const pillW = Math.max(76, role.length * 7.2 + 22);
        const pillX = -cardW / 2 - pillW - 16;
        badgeChunks.push(`
          <g transform="translate(${pillX}, ${y - 12})">
            <rect x="0" y="0" width="${pillW}" height="24" rx="12" class="lineage-gen-pill-bg ${themeCls}" />
            <text x="${pillW / 2}" y="15.5" text-anchor="middle" class="lineage-gen-label">${escapeXml(role)}</text>
          </g>
        `);

        // Vertical spine connector to next descendant in the bloodline
        if (i < total - 1) {
          const y1 = y + cardH / 2 + 2;
          const y2 = (i + 1) * stepY - cardH / 2 - 4;
          const midY = (y1 + y2) / 2;
          linkChunks.push(`
            <line x1="0" y1="${y1}" x2="0" y2="${y2}" class="lineage-spine-line ${themeCls}" />
            <polygon points="-5,${y2 - 5} 5,${y2 - 5} 0,${y2 + 2}" fill="${accentColor}" />
          `);

          // Optional generational age gap badge if both birth years are known
          const parentP = this.tree.individuals[pid];
          const childP = this.tree.individuals[chain[i + 1]];
          if (parentP?.birth?.year && childP?.birth?.year) {
            const diff = childP.birth.year - parentP.birth.year;
            if (diff > 10 && diff < 90) {
              const gapTxt = `+${diff} anni`;
              const gw = 58;
              badgeChunks.push(`
                <g transform="translate(${-gw / 2}, ${midY - 9})">
                  <rect x="0" y="0" width="${gw}" height="18" rx="9" class="lineage-gap-pill-bg" />
                  <text x="${gw / 2}" y="12.5" text-anchor="middle" class="lineage-gap-label">${gapTxt}</text>
                </g>
              `);
            }
          }
        }
      }

      this.linksLayer.innerHTML = linkChunks.join("");
      if (this.badgesLayer) {
        this.badgesLayer.innerHTML = badgeChunks.join("");
      }
      this._drawNodes(nodes, null, null);

      const maxY = (total - 1) * stepY + cardH / 2 + 40;
      this.bounds = {
        minX: -cardW / 2 - 135,
        maxX: cardW / 2 + 60,
        minY: -cardH / 2 - 78,
        maxY,
      };

      if (this.callbacks.onLineageRendered) {
        this.callbacks.onLineageRendered({
          type: lineageType,
          count: total,
          focusId,
          focusName: focusPerson.fullName,
        });
      }
    }

    // =========================================================================
    // 1. MYHERITAGE-STYLE FOCUS TREE
    //    - Parents stay side-by-side right above children at every generation!
    //    - Siblings of focus person show their spouses & children too!
    // =========================================================================
    _renderFocusTree() {
      const focusId = this.focusPersonId;
      if (!focusId || !this.tree.individuals[focusId]) return;

      const cardW = this.compactCards ? COMPACT_W : CARD_W;
      const cardH = this.compactCards ? COMPACT_H : CARD_H;
      const gapX = this.compactCards ? 24 : SIBLING_GAP_X;
      const gapY = this.compactCards ? 132 : LEVEL_GAP_Y;
      const spouseGap = this.compactCards ? 48 : SPOUSE_GAP_X;

      const placedNodes = new Map(); // id -> { id, x, y, w, h, role }
      const connectors = [];

      const placeNode = (id, x, y, role = "") => {
        if (!placedNodes.has(id)) {
          placedNodes.set(id, { id, x, y, w: cardW, h: cardH, role });
          this.nodePositions.set(id, { x, y, w: cardW, h: cardH });
        }
      };

      // Helper: recursively build a descendant subtree for any person (focus person, sibling, child, etc.)
      // Supports placing spouse on the left (if person is female and has 1 husband) or right (default)
      const visitedDesc = new Set();

      const buildDescendantSubtree = (pid, depth) => {
        visitedDesc.add(pid);
        const p = this.tree.individuals[pid];
        const famsList = (p?.fams || [])
          .map((fid) => this.tree.families[fid])
          .filter(Boolean);

        const spouses = [];
        const childSubtrees = [];

        for (const fam of famsList) {
          const spId = fam.husband === pid ? fam.wife : fam.husband;
          if (spId && this.tree.individuals[spId] && !visitedDesc.has(spId)) {
            visitedDesc.add(spId);
            spouses.push({
              id: spId,
              famId: fam.id,
              marriageYear: fam.marriage?.year || "",
              isHusband: fam.husband === spId,
            });
          }
          if (depth < this.descendantGens) {
            for (const cid of fam.children || []) {
              if (this.tree.individuals[cid] && !visitedDesc.has(cid)) {
                const chSub = buildDescendantSubtree(cid, depth + 1);
                chSub.parentFamId = fam.id;
                childSubtrees.push(chSub);
              }
            }
          }
        }

        // Follow MyHeritage convention: if person is Female and has 1 male spouse, place Husband on Left, Wife on Right
        const spouseOnLeft =
          spouses.length === 1 && p?.sex === "F" && spouses[0].isHusband && pid !== focusId;

        const coupleWidth = cardW + spouses.length * (cardW + spouseGap);
        let childrenTotalWidth = 0;
        if (childSubtrees.length > 0) {
          childrenTotalWidth =
            childSubtrees.reduce((acc, c) => acc + c.width, 0) +
            (childSubtrees.length - 1) * gapX * 1.3;
        }

        return {
          id: pid,
          depth,
          spouses,
          spouseOnLeft,
          children: childSubtrees,
          coupleWidth,
          width: Math.max(coupleWidth, childrenTotalWidth),
        };
      };

      const layoutDescendantSubtree = (node, centerX, y) => {
        let personX = centerX;
        const spousePositions = new Map();

        if (node.spouses.length === 1 && node.spouseOnLeft) {
          // Husband on Left, Blood person (Wife) on Right
          const sp = node.spouses[0];
          const spX = centerX - (cardW + spouseGap) / 2;
          personX = centerX + (cardW + spouseGap) / 2;
          placeNode(sp.id, spX, y, "spouse");
          placeNode(node.id, personX, y, node.id === focusId ? "focus" : "descendant");
          spousePositions.set(sp.famId, {
            p1X: spX,
            p2X: personX,
            midX: centerX,
            marriageYear: sp.marriageYear,
          });
        } else {
          // Blood person on Left, Spouse(s) on Right
          if (node.spouses.length > 0) {
            personX = centerX - (node.spouses.length * (cardW + spouseGap)) / 2;
          }
          placeNode(node.id, personX, y, node.id === focusId ? "focus" : "descendant");
          let prevSpX = personX;
          let curSpX = personX + cardW + spouseGap;
          for (const sp of node.spouses) {
            placeNode(sp.id, curSpX, y, "spouse");
            spousePositions.set(sp.famId, {
              p1X: prevSpX,
              p2X: curSpX,
              midX: (prevSpX + curSpX) / 2,
              marriageYear: sp.marriageYear,
            });
            prevSpX = curSpX;
            curSpX += cardW + spouseGap;
          }
        }

        node.placedPersonX = personX;
        node.placedY = y;

        // Layout children below (centered on centerX so children stay strictly inside node.width!)
        if (node.children.length > 0) {
          const nextY = y + gapY;
          const totalChildrenW =
            node.children.reduce((acc, c) => acc + c.width, 0) +
            (node.children.length - 1) * gapX * 1.3;

          let curLeft = centerX - totalChildrenW / 2;

          const childrenByFam = new Map();
          for (const ch of node.children) {
            const chCenter = curLeft + ch.width / 2;
            layoutDescendantSubtree(ch, chCenter, nextY);
            const famKey = ch.parentFamId || "default";
            if (!childrenByFam.has(famKey)) childrenByFam.set(famKey, []);
            // Connect parent line directly into the blood child's card (ch.placedPersonX)!
            childrenByFam.get(famKey).push({
              x: ch.placedPersonX,
              y: nextY,
              id: ch.id,
            });
            curLeft += ch.width + gapX * 1.3;
          }

          for (const [famKey, chCoords] of childrenByFam.entries()) {
            const spInfo = spousePositions.get(famKey);
            if (spInfo) {
              connectors.push({
                type: "couple-children",
                famId: famKey,
                p1: { x: spInfo.p1X, y },
                p2: { x: spInfo.p2X, y },
                mid: { x: spInfo.midX, y },
                marriageYear: spInfo.marriageYear,
                children: chCoords,
              });
            } else {
              connectors.push({
                type: "single-parent",
                famId: famKey,
                parent: { x: personX, y, id: node.id },
                children: chCoords,
              });
            }
          }
        }

        // Marriage connectors for couples with no children rendered
        for (const sp of node.spouses) {
          const hasChildrenConn = connectors.some((c) => c.famId === sp.famId);
          if (!hasChildrenConn) {
            const spInfo = spousePositions.get(sp.famId);
            if (spInfo) {
              connectors.push({
                type: "couple-only",
                famId: sp.famId,
                p1: { x: spInfo.p1X, y },
                p2: { x: spInfo.p2X, y },
                mid: { x: spInfo.midX, y },
                marriageYear: sp.marriageYear,
              });
            }
          }
        }
      };

      // Step A: Build Generation 0 (Focus Person + Siblings with their spouses & children!)
      const focusPerson = this.tree.individuals[focusId];
      const parentFamId = focusPerson.famc?.[0] || null;
      const parentFam = parentFamId ? this.tree.families[parentFamId] : null;

      const gen0Subtrees = [];
      if (this.showSiblings && parentFam && parentFam.children && parentFam.children.length > 1) {
        for (const cid of parentFam.children) {
          if (this.tree.individuals[cid] && !visitedDesc.has(cid)) {
            gen0Subtrees.push(buildDescendantSubtree(cid, 0));
          }
        }
      } else {
        gen0Subtrees.push(buildDescendantSubtree(focusId, 0));
      }

      // Layout Generation 0 subtrees side by side, then shift so focusPerson is near x = 0
      const totalGen0W =
        gen0Subtrees.reduce((acc, s) => acc + s.width, 0) + (gen0Subtrees.length - 1) * gapX * 1.6;
      let curGen0Left = -totalGen0W / 2;
      const gen0BloodChildrenCoords = [];

      for (const sub of gen0Subtrees) {
        const subCenter = curGen0Left + sub.width / 2;
        layoutDescendantSubtree(sub, subCenter, 0);
        gen0BloodChildrenCoords.push({
          x: sub.placedPersonX,
          y: 0,
          id: sub.id,
        });
        curGen0Left += sub.width + gapX * 1.6;
      }

      // Step B: Coupled Ancestors Upwards (Gen -1 .. -this.ancestorGens)
      // Each node in the ancestor tree is a COUPLE UNIT (Father + Mother side-by-side!),
      // so parents are ALWAYS right next to each other and directly above their children!
      const visitedAnc = new Set();
      const buildAncestorCoupleTree = (famId, depth) => {
        if (!famId || depth > this.ancestorGens) return null;
        const fam = this.tree.families[famId];
        if (!fam) return null;

        const fatherId =
          fam.husband && this.tree.individuals[fam.husband] && !visitedAnc.has(fam.husband)
            ? fam.husband
            : null;
        const motherId =
          fam.wife && this.tree.individuals[fam.wife] && !visitedAnc.has(fam.wife)
            ? fam.wife
            : null;
        if (!fatherId && !motherId) return null;

        if (fatherId) visitedAnc.add(fatherId);
        if (motherId) visitedAnc.add(motherId);

        const father = fatherId ? this.tree.individuals[fatherId] : null;
        const mother = motherId ? this.tree.individuals[motherId] : null;

        const leftParentsTree =
          father && father.famc?.[0] && depth < this.ancestorGens
            ? buildAncestorCoupleTree(father.famc[0], depth + 1)
            : null;
        const rightParentsTree =
          mother && mother.famc?.[0] && depth < this.ancestorGens
            ? buildAncestorCoupleTree(mother.famc[0], depth + 1)
            : null;

        const ownCoupleW = fatherId && motherId ? cardW * 2 + spouseGap : cardW;
        const fatherOff = fatherId && motherId ? -(cardW + spouseGap) / 2 : 0;
        const motherOff = fatherId && motherId ? +(cardW + spouseGap) / 2 : 0;

        let leftCenterRel = 0;
        let rightCenterRel = 0;
        let leftExtent = ownCoupleW / 2;
        let rightExtent = ownCoupleW / 2;

        if (leftParentsTree && rightParentsTree) {
          leftCenterRel = Math.min(fatherOff, -gapX * 0.65 - leftParentsTree.rightExtent);
          rightCenterRel = Math.max(motherOff, +gapX * 0.65 + rightParentsTree.leftExtent);
          leftExtent = Math.max(ownCoupleW / 2, -(leftCenterRel - leftParentsTree.leftExtent));
          rightExtent = Math.max(ownCoupleW / 2, +(rightCenterRel + rightParentsTree.rightExtent));
        } else if (leftParentsTree) {
          leftCenterRel = fatherOff;
          leftExtent = Math.max(ownCoupleW / 2, -(leftCenterRel - leftParentsTree.leftExtent));
          rightExtent = Math.max(ownCoupleW / 2, +(leftCenterRel + leftParentsTree.rightExtent));
        } else if (rightParentsTree) {
          rightCenterRel = motherOff;
          leftExtent = Math.max(ownCoupleW / 2, -(rightCenterRel - rightParentsTree.leftExtent));
          rightExtent = Math.max(ownCoupleW / 2, +(rightCenterRel + rightParentsTree.rightExtent));
        }

        return {
          famId,
          fatherId,
          motherId,
          marriageYear: fam.marriage?.year || "",
          depth,
          ownCoupleW,
          leftExtent,
          rightExtent,
          width: leftExtent + rightExtent,
          leftCenterRel,
          rightCenterRel,
          leftParents: leftParentsTree,
          rightParents: rightParentsTree,
        };
      };

      const layoutAncestorCoupleTree = (coupleNode, centerX, y, childrenCoords) => {
        if (!coupleNode) return;

        let fatherX = centerX;
        let motherX = centerX;

        if (coupleNode.fatherId && coupleNode.motherId) {
          // Father and Mother stay side-by-side right around centerX!
          fatherX = centerX - (cardW + spouseGap) / 2;
          motherX = centerX + (cardW + spouseGap) / 2;
          placeNode(coupleNode.fatherId, fatherX, y, "ancestor");
          placeNode(coupleNode.motherId, motherX, y, "ancestor");

          connectors.push({
            type: "couple-children",
            famId: coupleNode.famId,
            p1: { x: fatherX, y },
            p2: { x: motherX, y },
            mid: { x: centerX, y },
            marriageYear: coupleNode.marriageYear,
            children: childrenCoords,
          });
        } else {
          const singleId = coupleNode.fatherId || coupleNode.motherId;
          placeNode(singleId, centerX, y, "ancestor");
          connectors.push({
            type: "single-parent",
            famId: coupleNode.famId,
            parent: { x: centerX, y, id: singleId },
            children: childrenCoords,
          });
        }

        // Now place Father's parents and Mother's parents one row above (y - gapY)
        const nextY = y - gapY;
        const leftT = coupleNode.leftParents;
        const rightT = coupleNode.rightParents;

        if (leftT) {
          layoutAncestorCoupleTree(leftT, centerX + coupleNode.leftCenterRel, nextY, [
            { x: fatherX, y, id: coupleNode.fatherId },
          ]);
        }
        if (rightT) {
          layoutAncestorCoupleTree(rightT, centerX + coupleNode.rightCenterRel, nextY, [
            { x: motherX, y, id: coupleNode.motherId },
          ]);
        }
      };

      if (parentFamId && this.ancestorGens > 0) {
        const rootAncCouple = buildAncestorCoupleTree(parentFamId, 1);
        if (rootAncCouple) {
          // Center parents directly above the blood children of generation 0!
          const minChildX = Math.min(...gen0BloodChildrenCoords.map((c) => c.x));
          const maxChildX = Math.max(...gen0BloodChildrenCoords.map((c) => c.x));
          const parentsCenterX = (minChildX + maxChildX) / 2;
          layoutAncestorCoupleTree(rootAncCouple, parentsCenterX, -gapY, gen0BloodChildrenCoords);
        }
      }

      const connectedFamIds = new Set(connectors.map((c) => c.famId).filter(Boolean));
      this._drawConnectors(connectors, cardW, cardH);
      this._drawNodes(Array.from(placedNodes.values()), placedNodes, connectedFamIds);
      this._computeBounds(cardW, cardH);
    }

    // =========================================================================
    // 2. ANCESTOR FAN CHART (VENTAGLIO DEGLI ANTENATI)
    // =========================================================================
    _renderFanChart() {
      const focusId = this.focusPersonId;
      if (!focusId || !this.tree.individuals[focusId]) return;

      const maxGen = this.fanGens || 5;
      const totalAngleDeg = this.fanAngle || 220;
      const startAngleDeg = -90 - totalAngleDeg / 2;
      const innerR = 78;

      const degToRad = (d) => (d * Math.PI) / 180;

      // Progressive ring widths: wider radial rings for gen 4+ so full names fit without ellipsis
      const getRingWidth = (g) => {
        const stepA = totalAngleDeg / (1 << g);
        const isTangential = g <= 3 && stepA > 22;
        if (isTangential) {
          return g === 1 ? 72 : g === 2 ? 76 : 80;
        }
        if (g === 3) return 100;
        if (g === 4) return 108;
        if (g === 5) return 116;
        if (g === 6) return 124;
        if (g === 7) return 128;
        if (g === 8) return 126;
        if (g === 9) return 122;
        return 116;
      };

      const ringRadii = [{ r1: 0, r2: innerR }];
      for (let g = 1; g <= maxGen; g++) {
        const prevR2 = ringRadii[g - 1].r2;
        ringRadii[g] = { r1: prevR2, r2: prevR2 + getRingWidth(g) };
      }

      const polarToCartesian = (cx, cy, r, angleDeg) => {
        const rad = degToRad(angleDeg);
        return {
          x: cx + r * Math.cos(rad),
          y: cy + r * Math.sin(rad),
        };
      };

      const createWedgePath = (r1, r2, a1, a2) => {
        const span = Math.min(359.5, a2 - a1);
        const endA = a1 + span;
        const p1 = polarToCartesian(0, 0, r2, a1);
        const p2 = polarToCartesian(0, 0, r2, endA);
        const p3 = polarToCartesian(0, 0, r1, endA);
        const p4 = polarToCartesian(0, 0, r1, a1);
        const largeArc = span > 180 ? 1 : 0;
        return [
          `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
          `A ${r2} ${r2} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
          `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
          `A ${r1} ${r1} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
          "Z",
        ].join(" ");
      };

      const isLightTheme = document.documentElement.getAttribute("data-theme") === "light";
      const fullColor = this.fanFullColor !== false;

      const getBranchHue = (gen, index) => {
        const totalSlots = 1 << gen;
        const ratio = index / totalSlots;
        if (ratio < 0.25) return 214;
        if (ratio < 0.5) return 164;
        if (ratio < 0.75) return 32;
        return 342;
      };

      const getWedgeColor = (gen, index, isEmpty, isAiUnverified) => {
        if (isEmpty) {
          return isLightTheme ? "rgba(148, 163, 184, 0.11)" : "rgba(148, 163, 184, 0.08)";
        }
        if (!fullColor) {
          if (isAiUnverified) {
            return isLightTheme ? "#fffbeb" : "rgba(245, 158, 11, 0.14)";
          }
          return isLightTheme ? "#ffffff" : "#182235";
        }
        if (isAiUnverified) {
          return isLightTheme ? "#fef3c7" : "rgba(245, 158, 11, 0.28)";
        }
        const hue = getBranchHue(gen, index);
        if (isLightTheme) {
          const sat = hue === 32 ? 85 : 74;
          const lightness = Math.min(93, 83 + (gen - 1) * 1.15);
          return `hsl(${hue}, ${sat}%, ${lightness}%)`;
        }
        const lightness = Math.min(38, 22 + gen * 2.0);
        return `hsl(${hue}, 68%, ${lightness}%)`;
      };

      const getBorderAccentColor = (gen, index, isAiUnverified) => {
        if (isAiUnverified) {
          return isLightTheme ? "#d97706" : "#f59e0b";
        }
        const hue = getBranchHue(gen, index);
        return isLightTheme ? `hsl(${hue}, 78%, 50%)` : `hsl(${hue}, 78%, 58%)`;
      };

      const slotMap = new Map();
      slotMap.set("0:0", focusId);

      for (let g = 0; g < maxGen; g++) {
        const count = 1 << g;
        for (let i = 0; i < count; i++) {
          const pid = slotMap.get(`${g}:${i}`);
          if (!pid || !this.tree.individuals[pid]) continue;
          const p = this.tree.individuals[pid];
          if (p.famc && p.famc.length > 0) {
            const fam = this.tree.families[p.famc[0]];
            if (fam) {
              if (fam.husband && this.tree.individuals[fam.husband]) {
                slotMap.set(`${g + 1}:${i * 2}`, fam.husband);
              }
              if (fam.wife && this.tree.individuals[fam.wife]) {
                slotMap.set(`${g + 1}:${i * 2 + 1}`, fam.wife);
              }
            }
          }
        }
      }

      for (let g = 1; g <= maxGen; g++) {
        const count = 1 << g;
        const { r1, r2 } = ringRadii[g];
        const stepAngle = totalAngleDeg / count;

        for (let i = 0; i < count; i++) {
          const a1 = startAngleDeg + i * stepAngle;
          const a2 = a1 + stepAngle;
          const midA = (a1 + a2) / 2;
          const midR = (r1 + r2) / 2;
          const centerPt = polarToCartesian(0, 0, midR, midA);

          const pid = slotMap.get(`${g}:${i}`);
          const person = pid ? this.tree.individuals[pid] : null;
          const childPid = slotMap.get(`${g - 1}:${Math.floor(i / 2)}`);

          if (!person && !childPid) continue;

          const wedgeG = document.createElementNS("http://www.w3.org/2000/svg", "g");
          const isHighlighted =
            person && this.kinshipHighlight && this.kinshipHighlight.personIds.has(person.id);
          const isSelected = person && this.selectedPersonId === person.id;
          const isAiUnverified = !!(
            person &&
            typeof person.notes === "string" &&
            person.notes.includes("[DA VERIFICARE")
          );

          wedgeG.setAttribute(
            "class",
            `fan-wedge ${person ? "occupied" : "empty-slot"} ${isSelected ? "selected" : ""} ${
              isHighlighted ? "kinship-active" : ""
            } ${isAiUnverified ? "ai-unverified" : ""}`
          );

          const angleGap =
            stepAngle > 1.2
              ? Math.min(0.35, stepAngle * 0.12)
              : stepAngle > 0.45
              ? stepAngle * 0.08
              : 0;
          const wA1 = a1 + angleGap;
          const wA2 = a2 - angleGap;
          const accentThick = g >= 8 ? 4.5 : 6;

          const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
          path.setAttribute("d", createWedgePath(r1, r2, wA1, wA2));
          path.setAttribute("fill", getWedgeColor(g, i, !person, isAiUnverified));
          const defaultOccupiedStroke = isLightTheme
            ? fullColor
              ? "rgba(255,255,255,0.85)"
              : "rgba(100,116,139,0.26)"
            : fullColor
            ? "rgba(255,255,255,0.16)"
            : "rgba(148,163,184,0.24)";
          const defaultEmptyStroke = isLightTheme
            ? "rgba(100,116,139,0.22)"
            : "rgba(148,163,184,0.12)";
          path.setAttribute(
            "stroke",
            isHighlighted
              ? "#fbbf24"
              : isSelected
              ? isLightTheme
                ? "#0284c7"
                : "#60a5fa"
              : isAiUnverified
              ? "#f59e0b"
              : person
              ? defaultOccupiedStroke
              : defaultEmptyStroke
          );
          const baseStrokeW = g >= 8 ? "0.55" : g >= 6 ? "0.8" : "1";
          path.setAttribute(
            "stroke-width",
            isHighlighted || isSelected ? "2.5" : isAiUnverified ? "1.6" : baseStrokeW
          );
          wedgeG.appendChild(path);

          if (person && !fullColor) {
            const accentPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
            accentPath.setAttribute("class", "fan-wedge-accent");
            accentPath.setAttribute("d", createWedgePath(r2 - accentThick, r2, wA1, wA2));
            accentPath.setAttribute("fill", getBorderAccentColor(g, i, isAiUnverified));
            accentPath.setAttribute("pointer-events", "none");
            wedgeG.appendChild(accentPath);
          }

          if (person) {
            this.nodePositions.set(person.id, { x: centerPt.x, y: centerPt.y, w: 60, h: 40 });

            const effectiveR2 = !fullColor ? r2 - accentThick : r2;
            const textMidR = (r1 + effectiveR2) / 2;
            const textCenterPt = polarToCartesian(0, 0, textMidR, midA);

            const textG = document.createElementNS("http://www.w3.org/2000/svg", "g");
            const isTangential = g <= 3 && stepAngle > 22;
            let rot = midA;
            if (isTangential) {
              rot = midA + 90;
              if (rot > 90 && rot < 270) rot += 180;
            } else {
              if (midA > 90 || midA < -90) rot = midA + 180;
            }
            textG.setAttribute(
              "transform",
              `translate(${textCenterPt.x.toFixed(1)}, ${textCenterPt.y.toFixed(1)}) rotate(${rot.toFixed(1)})`
            );

            const fullName = (
              person.fullName ||
              [person.givenName, person.surname].filter(Boolean).join(" ") ||
              "Sconosciuto"
            ).trim();
            const years = getLifeYears(person);
            const showYears = !!(years && g <= 4);

            const radialThick = effectiveR2 - r1;
            const wedgeAngleRad = degToRad(Math.max(0.05, wA2 - wA1));
            const innerArc = r1 * wedgeAngleRad;
            const midArc = textMidR * wedgeAngleRad;

            const availW = isTangential
              ? Math.max(24, Math.min(midArc * 0.86, innerArc * 1.02) - 10)
              : Math.max(24, radialThick - 14);
            const availH = isTangential
              ? Math.max(16, radialThick - 12)
              : Math.max(2.6, innerArc * 0.88);

            const baseFontMap = {
              1: 13,
              2: 12,
              3: 11,
              4: 10.5,
              5: 9.6,
              6: 8.4,
              7: 7.2,
              8: 5.8,
              9: 4.5,
              10: 3.2,
            };
            const baseFs = baseFontMap[g] || 3.2;

            // Evaluate 1-line vs 2-line (Nome / Cognome) fit without truncation
            const w1At10 = Math.max(1, measureTextWidth(fullName, 10, 600));
            const vFactor1 = showYears ? 2.45 : 1.28;
            const fs1 = Math.min(baseFs, availH / vFactor1, (10 * availW) / w1At10);

            const twoLines = splitNameTwoLines(person, fullName);
            let useTwoLines = false;
            let nameFs = fs1;

            if (twoLines.length === 2) {
              const w2At10 = Math.max(
                1,
                measureTextWidth(twoLines[0], 10, 600),
                measureTextWidth(twoLines[1], 10, 600)
              );
              const vFactor2 = showYears ? 3.55 : 2.38;
              const fs2 = Math.min(baseFs, availH / vFactor2, (10 * availW) / w2At10);
              if (fs2 >= fs1 * 0.92 && fs2 >= 6.0) {
                useTwoLines = true;
                nameFs = fs2;
              }
            }

            nameFs = Math.max(1.8, nameFs);

            let yearsFs = 0;
            if (showYears) {
              const yWAt10 = Math.max(1, measureTextWidth(years, 10, 500));
              yearsFs = Math.max(
                5.0,
                Math.min(nameFs - 1.4, nameFs * 0.86, (10 * availW) / yWAt10)
              );
            }

            let innerSvg = "";
            if (useTwoLines) {
              if (showYears) {
                const yLine1 = -(nameFs * 1.05);
                const yLine2 = nameFs * 0.05;
                const yYears = nameFs * 1.08;
                innerSvg = `
                  <text class="fan-text-name" y="${yLine1.toFixed(1)}" font-size="${nameFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(twoLines[0])}</text>
                  <text class="fan-text-name" y="${yLine2.toFixed(1)}" font-size="${nameFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(twoLines[1])}</text>
                  <text class="fan-text-years" y="${yYears.toFixed(1)}" font-size="${yearsFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(years)}</text>
                `;
              } else {
                const offset = nameFs * 0.58;
                innerSvg = `
                  <text class="fan-text-name" y="${(-offset).toFixed(1)}" font-size="${nameFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(twoLines[0])}</text>
                  <text class="fan-text-name" y="${offset.toFixed(1)}" font-size="${nameFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(twoLines[1])}</text>
                `;
              }
            } else if (showYears) {
              const yName = -(yearsFs * 0.62);
              const yYears = nameFs * 0.65;
              innerSvg = `
                <text class="fan-text-name" y="${yName.toFixed(1)}" font-size="${nameFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(fullName)}</text>
                <text class="fan-text-years" y="${yYears.toFixed(1)}" font-size="${yearsFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(years)}</text>
              `;
            } else {
              innerSvg = `
                <text class="fan-text-name" y="0" font-size="${nameFs.toFixed(2)}" text-anchor="middle" dominant-baseline="central">${escapeXml(fullName)}</text>
              `;
            }

            textG.innerHTML = innerSvg;
            wedgeG.appendChild(textG);

            wedgeG.addEventListener("mouseenter", (e) => {
              this._showFanTooltip(e, fullName, years, g);
            });
            wedgeG.addEventListener("mousemove", (e) => {
              this._positionFanTooltip(e);
            });
            wedgeG.addEventListener("mouseleave", () => {
              this._hideFanTooltip();
            });
            wedgeG.addEventListener("click", (e) => {
              if (this.panMoved) return;
              e.stopPropagation();
              if (this.callbacks.onSelectPerson) this.callbacks.onSelectPerson(person.id);
            });
            wedgeG.addEventListener("dblclick", (e) => {
              e.stopPropagation();
              if (this.callbacks.onFocusPerson) this.callbacks.onFocusPerson(person.id);
            });
          } else if (childPid && g <= 4 && !this.readOnly) {
            const role = i % 2 === 0 ? "father" : "mother";
            const plusText = document.createElementNS("http://www.w3.org/2000/svg", "text");
            plusText.setAttribute("x", centerPt.x.toFixed(1));
            plusText.setAttribute("y", (centerPt.y + 4).toFixed(1));
            plusText.setAttribute("text-anchor", "middle");
            plusText.setAttribute("class", "fan-empty-plus");
            plusText.textContent = role === "father" ? "+ Padre" : "+ Madre";
            wedgeG.appendChild(plusText);

            wedgeG.addEventListener("click", (e) => {
              if (this.panMoved) return;
              e.stopPropagation();
              if (this.callbacks.onQuickAddRelative) {
                this.callbacks.onQuickAddRelative(childPid, role);
              }
            });
          }

          this.nodesLayer.appendChild(wedgeG);
        }
      }

      const fp = this.tree.individuals[focusId];
      this.nodePositions.set(focusId, { x: 0, y: 0, w: innerR * 2, h: innerR * 2 });
      const centerGiven = fp.givenName || fp.fullName || "";
      const centerSurname = fp.surname || "";
      const centerYears = getLifeYears(fp);
      const centerMaxW = (innerR - 14) * 2;
      const centerGivenFs = Math.min(
        13,
        (10 * centerMaxW) / Math.max(1, measureTextWidth(centerGiven, 10, 700))
      );
      const centerSurnameFs = Math.min(
        12,
        (10 * centerMaxW) / Math.max(1, measureTextWidth(centerSurname, 10, 700))
      );
      const centerYearsFs = Math.min(
        10.5,
        (10 * (centerMaxW * 0.85)) / Math.max(1, measureTextWidth(centerYears, 10, 500))
      );
      const centerG = document.createElementNS("http://www.w3.org/2000/svg", "g");
      centerG.setAttribute("class", "fan-center-node");
      centerG.innerHTML = `
        <circle cx="0" cy="0" r="${innerR - 4}" class="fan-center-circle" filter="url(#card-shadow)" />
        <text y="-10" text-anchor="middle" dominant-baseline="central" class="fan-center-given" style="font-size:${centerGivenFs.toFixed(1)}px">${escapeXml(
          centerGiven
        )}</text>
        <text y="8" text-anchor="middle" dominant-baseline="central" class="fan-center-surname" style="font-size:${centerSurnameFs.toFixed(1)}px">${escapeXml(
          centerSurname
        )}</text>
        <text y="26" text-anchor="middle" dominant-baseline="central" class="fan-center-years" style="font-size:${centerYearsFs.toFixed(1)}px">${escapeXml(
          centerYears
        )}</text>
      `;
      centerG.addEventListener("click", (e) => {
        if (this.panMoved) return;
        e.stopPropagation();
        if (this.callbacks.onSelectPerson) this.callbacks.onSelectPerson(focusId);
      });
      this.nodesLayer.appendChild(centerG);

      const outerR = ringRadii[maxGen].r2 + 40;
      this.bounds = { minX: -outerR, maxX: outerR, minY: -outerR, maxY: outerR };
    }

    // =========================================================================
    // 3. BRANCHES VIEW ("VISTA RAMI")
    //    - MyHeritage-style planar hierarchical layout with ZERO overlapping lines!
    //    - Primary extended tree + collateral family branches in a 2D shelf grid
    //    - Plus curved inter-branch connection lines linking relatives across branches!
    // =========================================================================
    _renderBranchesTree() {
      const individuals = this.tree.individuals;
      const families = this.tree.families;
      const cardW = this.compactCards ? COMPACT_W : CARD_W;
      const cardH = this.compactCards ? COMPACT_H : CARD_H;
      const gapX = this.compactCards ? 24 : SIBLING_GAP_X;
      const gapY = this.compactCards ? 136 : LEVEL_GAP_Y;
      const spouseGap = this.compactCards ? 48 : SPOUSE_GAP_X;

      let activeIds = new Set(Object.keys(individuals));
      if (this.surnameFilter) {
        const q = this.surnameFilter.toLowerCase();
        const matched = new Set();
        for (const [id, p] of Object.entries(individuals)) {
          if (
            (p.surname || "").toLowerCase().includes(q) ||
            (p.marriedSurname || "").toLowerCase().includes(q)
          ) {
            matched.add(id);
            for (const fid of p.fams || []) {
              const f = families[fid];
              if (f) {
                if (f.husband && individuals[f.husband]) matched.add(f.husband);
                if (f.wife && individuals[f.wife]) matched.add(f.wife);
                for (const cid of f.children || []) {
                  if (individuals[cid]) matched.add(cid);
                }
              }
            }
            for (const fid of p.famc || []) {
              const f = families[fid];
              if (f) {
                if (f.husband && individuals[f.husband]) matched.add(f.husband);
                if (f.wife && individuals[f.wife]) matched.add(f.wife);
              }
            }
          }
        }
        if (matched.size > 0) activeIds = matched;
      }

      const globalVisited = new Set();
      const focusId =
        this.focusPersonId && activeIds.has(this.focusPersonId)
          ? this.focusPersonId
          : Array.from(activeIds)[0];

      // Shared planar subtree builders operating on globalVisited
      const buildDescSubtree = (pid, depth = 0, maxDepth = 45) => {
        globalVisited.add(pid);
        const p = individuals[pid];
        const famsList = (p?.fams || [])
          .map((fid) => families[fid])
          .filter(Boolean);

        const spouses = [];
        const childSubtrees = [];

        for (const fam of famsList) {
          const spId = fam.husband === pid ? fam.wife : fam.husband;
          if (spId && activeIds.has(spId) && !globalVisited.has(spId)) {
            globalVisited.add(spId);
            spouses.push({
              id: spId,
              famId: fam.id,
              marriageYear: fam.marriage?.year || "",
              isHusband: fam.husband === spId,
            });
          }
          if (depth < maxDepth) {
            for (const cid of fam.children || []) {
              if (activeIds.has(cid) && !globalVisited.has(cid)) {
                const chSub = buildDescSubtree(cid, depth + 1, maxDepth);
                chSub.parentFamId = fam.id;
                childSubtrees.push(chSub);
              }
            }
          }
        }

        const spouseOnLeft =
          spouses.length === 1 && p?.sex === "F" && spouses[0].isHusband && pid !== focusId;

        const coupleWidth = cardW + spouses.length * (cardW + spouseGap);
        let childrenTotalWidth = 0;
        if (childSubtrees.length > 0) {
          childrenTotalWidth =
            childSubtrees.reduce((acc, c) => acc + c.width, 0) +
            (childSubtrees.length - 1) * gapX * 1.3;
        }

        return {
          id: pid,
          depth,
          spouses,
          spouseOnLeft,
          children: childSubtrees,
          coupleWidth,
          width: Math.max(coupleWidth, childrenTotalWidth),
        };
      };

      const layoutDescSubtree = (node, centerX, y, placeFn, connList) => {
        let personX = centerX;
        const spousePositions = new Map();

        if (node.spouses.length === 1 && node.spouseOnLeft) {
          const sp = node.spouses[0];
          const spX = centerX - (cardW + spouseGap) / 2;
          personX = centerX + (cardW + spouseGap) / 2;
          placeFn(sp.id, spX, y, "spouse");
          placeFn(node.id, personX, y, node.id === focusId ? "focus" : "descendant");
          spousePositions.set(sp.famId, {
            p1X: spX,
            p2X: personX,
            midX: centerX,
            marriageYear: sp.marriageYear,
          });
        } else {
          if (node.spouses.length > 0) {
            personX = centerX - (node.spouses.length * (cardW + spouseGap)) / 2;
          }
          placeFn(node.id, personX, y, node.id === focusId ? "focus" : "descendant");
          let prevSpX = personX;
          let curSpX = personX + cardW + spouseGap;
          for (const sp of node.spouses) {
            placeFn(sp.id, curSpX, y, "spouse");
            spousePositions.set(sp.famId, {
              p1X: prevSpX,
              p2X: curSpX,
              midX: (prevSpX + curSpX) / 2,
              marriageYear: sp.marriageYear,
            });
            prevSpX = curSpX;
            curSpX += cardW + spouseGap;
          }
        }

        node.placedPersonX = personX;
        node.placedY = y;
        node.spousePositions = spousePositions;

        if (node.children.length > 0) {
          const nextY = y + gapY;
          const totalChildrenW =
            node.children.reduce((acc, c) => acc + c.width, 0) +
            (node.children.length - 1) * gapX * 1.3;

          let curLeft = centerX - totalChildrenW / 2;
          const childrenByFam = new Map();

          for (const ch of node.children) {
            const chCenter = curLeft + ch.width / 2;
            layoutDescSubtree(ch, chCenter, nextY, placeFn, connList);
            const famKey = ch.parentFamId || "default";
            if (!childrenByFam.has(famKey)) childrenByFam.set(famKey, []);
            childrenByFam.get(famKey).push({
              x: ch.placedPersonX,
              y: nextY,
              id: ch.id,
            });
            curLeft += ch.width + gapX * 1.3;
          }

          for (const [famKey, chCoords] of childrenByFam.entries()) {
            const spInfo = spousePositions.get(famKey);
            if (spInfo) {
              connList.push({
                type: "couple-children",
                famId: famKey,
                p1: { x: spInfo.p1X, y },
                p2: { x: spInfo.p2X, y },
                mid: { x: spInfo.midX, y },
                marriageYear: spInfo.marriageYear,
                children: chCoords,
              });
            } else {
              connList.push({
                type: "single-parent",
                famId: famKey,
                parent: { x: personX, y, id: node.id },
                children: chCoords,
              });
            }
          }
        }

        for (const sp of node.spouses) {
          const hasChildrenConn = connList.some((c) => c.famId === sp.famId);
          if (!hasChildrenConn) {
            const spInfo = spousePositions.get(sp.famId);
            if (spInfo) {
              connList.push({
                type: "couple-only",
                famId: sp.famId,
                p1: { x: spInfo.p1X, y },
                p2: { x: spInfo.p2X, y },
                mid: { x: spInfo.midX, y },
                marriageYear: spInfo.marriageYear,
              });
            }
          }
        }
      };

      const buildAncCoupleTree = (famId, depth = 1, maxAnc = 45) => {
        if (!famId || depth > maxAnc) return null;
        const fam = families[famId];
        if (!fam) return null;

        const fatherId =
          fam.husband && activeIds.has(fam.husband) && !globalVisited.has(fam.husband)
            ? fam.husband
            : null;
        const motherId =
          fam.wife && activeIds.has(fam.wife) && !globalVisited.has(fam.wife)
            ? fam.wife
            : null;
        if (!fatherId && !motherId) return null;

        if (fatherId) globalVisited.add(fatherId);
        if (motherId) globalVisited.add(motherId);

        const father = fatherId ? individuals[fatherId] : null;
        const mother = motherId ? individuals[motherId] : null;

        const leftParentsTree =
          father && father.famc?.[0] && depth < maxAnc
            ? buildAncCoupleTree(father.famc[0], depth + 1, maxAnc)
            : null;
        const rightParentsTree =
          mother && mother.famc?.[0] && depth < maxAnc
            ? buildAncCoupleTree(mother.famc[0], depth + 1, maxAnc)
            : null;

        const ownCoupleW = fatherId && motherId ? cardW * 2 + spouseGap : cardW;
        const fatherOff = fatherId && motherId ? -(cardW + spouseGap) / 2 : 0;
        const motherOff = fatherId && motherId ? +(cardW + spouseGap) / 2 : 0;

        let leftCenterRel = 0;
        let rightCenterRel = 0;
        let leftExtent = ownCoupleW / 2;
        let rightExtent = ownCoupleW / 2;

        if (leftParentsTree && rightParentsTree) {
          leftCenterRel = Math.min(fatherOff, -gapX * 0.65 - leftParentsTree.rightExtent);
          rightCenterRel = Math.max(motherOff, +gapX * 0.65 + rightParentsTree.leftExtent);
          leftExtent = Math.max(ownCoupleW / 2, -(leftCenterRel - leftParentsTree.leftExtent));
          rightExtent = Math.max(ownCoupleW / 2, +(rightCenterRel + rightParentsTree.rightExtent));
        } else if (leftParentsTree) {
          leftCenterRel = fatherOff;
          leftExtent = Math.max(ownCoupleW / 2, -(leftCenterRel - leftParentsTree.leftExtent));
          rightExtent = Math.max(ownCoupleW / 2, +(leftCenterRel + leftParentsTree.rightExtent));
        } else if (rightParentsTree) {
          rightCenterRel = motherOff;
          leftExtent = Math.max(ownCoupleW / 2, -(rightCenterRel - rightParentsTree.leftExtent));
          rightExtent = Math.max(ownCoupleW / 2, +(rightCenterRel + rightParentsTree.rightExtent));
        }

        return {
          famId,
          fatherId,
          motherId,
          marriageYear: fam.marriage?.year || "",
          depth,
          ownCoupleW,
          leftExtent,
          rightExtent,
          width: leftExtent + rightExtent,
          leftCenterRel,
          rightCenterRel,
          leftParents: leftParentsTree,
          rightParents: rightParentsTree,
        };
      };

      const layoutAncCoupleTree = (coupleNode, centerX, y, childrenCoords, placeFn, connList) => {
        if (!coupleNode) return;

        let fatherX = centerX;
        let motherX = centerX;

        if (coupleNode.fatherId && coupleNode.motherId) {
          fatherX = centerX - (cardW + spouseGap) / 2;
          motherX = centerX + (cardW + spouseGap) / 2;
          placeFn(coupleNode.fatherId, fatherX, y, "ancestor");
          placeFn(coupleNode.motherId, motherX, y, "ancestor");

          connList.push({
            type: "couple-children",
            famId: coupleNode.famId,
            p1: { x: fatherX, y },
            p2: { x: motherX, y },
            mid: { x: centerX, y },
            marriageYear: coupleNode.marriageYear,
            children: childrenCoords,
          });
        } else {
          const singleId = coupleNode.fatherId || coupleNode.motherId;
          placeFn(singleId, centerX, y, "ancestor");
          connList.push({
            type: "single-parent",
            famId: coupleNode.famId,
            parent: { x: centerX, y, id: singleId },
            children: childrenCoords,
          });
        }

        const nextY = y - gapY;
        if (coupleNode.leftParents) {
          layoutAncCoupleTree(
            coupleNode.leftParents,
            centerX + coupleNode.leftCenterRel,
            nextY,
            [{ x: fatherX, y, id: coupleNode.fatherId }],
            placeFn,
            connList
          );
        }
        if (coupleNode.rightParents) {
          layoutAncCoupleTree(
            coupleNode.rightParents,
            centerX + coupleNode.rightCenterRel,
            nextY,
            [{ x: motherX, y, id: coupleNode.motherId }],
            placeFn,
            connList
          );
        }
      };

      // Helper to create a self-contained layout block
      const createBlock = (title, subtitle = "") => {
        const nodes = new Map();
        const conns = [];
        const place = (id, x, y, role = "") => {
          if (!nodes.has(id)) {
            nodes.set(id, { id, x, y, w: cardW, h: cardH, role });
          }
        };
        return { title, subtitle, nodes, conns, place, parentLinkBadge: null };
      };

      const finalizeBlockBounds = (blk) => {
        let minX = Infinity,
          maxX = -Infinity,
          minY = Infinity,
          maxY = -Infinity;
        for (const n of blk.nodes.values()) {
          minX = Math.min(minX, n.x - cardW / 2);
          maxX = Math.max(maxX, n.x + cardW / 2);
          minY = Math.min(minY, n.y - cardH / 2);
          maxY = Math.max(maxY, n.y + cardH / 2);
        }
        if (minX === Infinity) {
          minX = 0;
          maxX = cardW;
          minY = 0;
          maxY = cardH;
        }
        blk.minX = minX;
        blk.maxX = maxX;
        blk.minY = minY;
        blk.maxY = maxY;
        blk.width = maxX - minX;
        blk.height = maxY - minY;
        return blk;
      };

      const allBlocks = [];

      // =====================================================================
      // BLOCK 0: PRIMARY EXTENDED TREE (Focus Person + Siblings + Uncles/Cousins + Ancestors)
      // =====================================================================
      if (focusId && activeIds.has(focusId)) {
        const fp = individuals[focusId];
        const primaryBlock = createBlock(
          `Albero Principale — ${fp.fullName}`,
          "Antenati diretti, fratelli, zii, cugini e discendenti"
        );

        const parentFamId = fp.famc?.[0] || null;
        const parentFam = parentFamId ? families[parentFamId] : null;

        // 1. Generation 0: Focus person + siblings (and all their descendants)
        const gen0Subtrees = [];
        if (parentFam && parentFam.children && parentFam.children.length > 1) {
          for (const cid of parentFam.children) {
            if (activeIds.has(cid) && !globalVisited.has(cid)) {
              gen0Subtrees.push(buildDescSubtree(cid, 0));
            }
          }
        } else {
          gen0Subtrees.push(buildDescSubtree(focusId, 0));
        }

        const totalGen0W =
          gen0Subtrees.reduce((acc, s) => acc + s.width, 0) +
          (gen0Subtrees.length - 1) * gapX * 1.5;
        let curGen0Left = -totalGen0W / 2;
        const gen0BloodCoords = [];

        for (const sub of gen0Subtrees) {
          const subCenter = curGen0Left + sub.width / 2;
          layoutDescSubtree(sub, subCenter, 0, primaryBlock.place, primaryBlock.conns);
          gen0BloodCoords.push({ x: sub.placedPersonX, y: 0, id: sub.id });
          curGen0Left += sub.width + gapX * 1.5;
        }

        // 2. Generation -1 (Parents + Paternal Uncles/Cousins on Outer Left + Maternal Uncles/Cousins on Outer Right)
        //    and Generations <= -2 (Paternal & Maternal Ancestor Trees)
        if (parentFam) {
          const fatherId =
            parentFam.husband && activeIds.has(parentFam.husband) && !globalVisited.has(parentFam.husband)
              ? parentFam.husband
              : null;
          const motherId =
            parentFam.wife && activeIds.has(parentFam.wife) && !globalVisited.has(parentFam.wife)
              ? parentFam.wife
              : null;

          if (fatherId) globalVisited.add(fatherId);
          if (motherId) globalVisited.add(motherId);

          const minChildX = Math.min(...gen0BloodCoords.map((c) => c.x));
          const maxChildX = Math.max(...gen0BloodCoords.map((c) => c.x));
          const parentsCenterX = (minChildX + maxChildX) / 2;

          let fatherX = parentsCenterX;
          let motherX = parentsCenterX;

          if (fatherId && motherId) {
            fatherX = parentsCenterX - (cardW + spouseGap) / 2;
            motherX = parentsCenterX + (cardW + spouseGap) / 2;
            primaryBlock.place(fatherId, fatherX, -gapY, "ancestor");
            primaryBlock.place(motherId, motherX, -gapY, "ancestor");
            primaryBlock.conns.push({
              type: "couple-children",
              famId: parentFamId,
              p1: { x: fatherX, y: -gapY },
              p2: { x: motherX, y: -gapY },
              mid: { x: parentsCenterX, y: -gapY },
              marriageYear: parentFam.marriage?.year || "",
              children: gen0BloodCoords,
            });
          } else if (fatherId || motherId) {
            const singleId = fatherId || motherId;
            primaryBlock.place(singleId, parentsCenterX, -gapY, "ancestor");
            primaryBlock.conns.push({
              type: "single-parent",
              famId: parentFamId,
              parent: { x: parentsCenterX, y: -gapY, id: singleId },
              children: gen0BloodCoords,
            });
          }

          // Paternal Uncles/Aunts (Father's siblings) placed on the OUTER LEFT of Generation -1 (y = -gapY)
          const father = fatherId ? individuals[fatherId] : null;
          const patGrandFamId = father?.famc?.[0] || null;
          const patGrandFam = patGrandFamId ? families[patGrandFamId] : null;
          const patUncleCoords = [];

          if (patGrandFam && patGrandFam.children) {
            const patUncleSubs = [];
            for (const uId of patGrandFam.children) {
              if (uId !== fatherId && activeIds.has(uId) && !globalVisited.has(uId)) {
                patUncleSubs.push(buildDescSubtree(uId, 0));
              }
            }
            if (patUncleSubs.length > 0) {
              const totalPatUnclesW =
                patUncleSubs.reduce((acc, s) => acc + s.width, 0) +
                (patUncleSubs.length - 1) * gapX * 1.4;
              const leftBound = Math.min(-totalGen0W / 2, fatherX - cardW / 2) - gapX * 2.2;
              let curUncleLeft = leftBound - totalPatUnclesW;
              for (const uSub of patUncleSubs) {
                const uCenter = curUncleLeft + uSub.width / 2;
                layoutDescSubtree(uSub, uCenter, -gapY, primaryBlock.place, primaryBlock.conns);
                patUncleCoords.push({ x: uSub.placedPersonX, y: -gapY, id: uSub.id });
                curUncleLeft += uSub.width + gapX * 1.4;
              }
            }
          }
          if (fatherId) {
            patUncleCoords.push({ x: fatherX, y: -gapY, id: fatherId });
          }

          // Maternal Uncles/Aunts (Mother's siblings) placed on the OUTER RIGHT of Generation -1 (y = -gapY)
          const mother = motherId ? individuals[motherId] : null;
          const matGrandFamId = mother?.famc?.[0] || null;
          const matGrandFam = matGrandFamId ? families[matGrandFamId] : null;
          const matAuntCoords = [];

          if (motherId) {
            matAuntCoords.push({ x: motherX, y: -gapY, id: motherId });
          }
          if (matGrandFam && matGrandFam.children) {
            const matAuntSubs = [];
            for (const aId of matGrandFam.children) {
              if (aId !== motherId && activeIds.has(aId) && !globalVisited.has(aId)) {
                matAuntSubs.push(buildDescSubtree(aId, 0));
              }
            }
            if (matAuntSubs.length > 0) {
              let curAuntLeft = Math.max(totalGen0W / 2, motherX + cardW / 2) + gapX * 2.2;
              for (const aSub of matAuntSubs) {
                const aCenter = curAuntLeft + aSub.width / 2;
                layoutDescSubtree(aSub, aCenter, -gapY, primaryBlock.place, primaryBlock.conns);
                matAuntCoords.push({ x: aSub.placedPersonX, y: -gapY, id: aSub.id });
                curAuntLeft += aSub.width + gapX * 1.4;
              }
            }
          }

          // Build Paternal & Maternal Ancestor Trees from Generation -2 upwards (y <= -2*gapY)
          const patAncTree = patGrandFamId ? buildAncCoupleTree(patGrandFamId, 2) : null;
          const matAncTree = matGrandFamId ? buildAncCoupleTree(matGrandFamId, 2) : null;

          if (patAncTree && matAncTree) {
            const patDesiredCenter =
              (Math.min(...patUncleCoords.map((c) => c.x)) +
                Math.max(...patUncleCoords.map((c) => c.x))) /
              2;
            const matDesiredCenter =
              (Math.min(...matAuntCoords.map((c) => c.x)) +
                Math.max(...matAuntCoords.map((c) => c.x))) /
              2;

            const patCenter = Math.min(
              patDesiredCenter,
              parentsCenterX - gapX * 0.8 - patAncTree.rightExtent
            );
            const matCenter = Math.max(
              matDesiredCenter,
              parentsCenterX + gapX * 0.8 + matAncTree.leftExtent
            );

            layoutAncCoupleTree(
              patAncTree,
              patCenter,
              -2 * gapY,
              patUncleCoords,
              primaryBlock.place,
              primaryBlock.conns
            );
            layoutAncCoupleTree(
              matAncTree,
              matCenter,
              -2 * gapY,
              matAuntCoords,
              primaryBlock.place,
              primaryBlock.conns
            );
          } else if (patAncTree) {
            const patCenter =
              (Math.min(...patUncleCoords.map((c) => c.x)) +
                Math.max(...patUncleCoords.map((c) => c.x))) /
              2;
            layoutAncCoupleTree(
              patAncTree,
              patCenter,
              -2 * gapY,
              patUncleCoords,
              primaryBlock.place,
              primaryBlock.conns
            );
          } else if (matAncTree) {
            const matCenter =
              (Math.min(...matAuntCoords.map((c) => c.x)) +
                Math.max(...matAuntCoords.map((c) => c.x))) /
              2;
            layoutAncCoupleTree(
              matAncTree,
              matCenter,
              -2 * gapY,
              matAuntCoords,
              primaryBlock.place,
              primaryBlock.conns
            );
          }
        }

        finalizeBlockBounds(primaryBlock);
        allBlocks.push(primaryBlock);
      }

      // =====================================================================
      // SECONDARY FAMILY LINEAGE BLOCKS (for all remaining unvisited relatives)
      // =====================================================================
      const countReachableDesc = (startPid) => {
        const seen = new Set();
        const walk = (pid) => {
          if (!pid || !activeIds.has(pid) || globalVisited.has(pid) || seen.has(pid)) return;
          seen.add(pid);
          const p = individuals[pid];
          for (const fid of p?.fams || []) {
            const fam = families[fid];
            if (!fam) continue;
            const spId = fam.husband === pid ? fam.wife : fam.husband;
            if (spId && activeIds.has(spId) && !globalVisited.has(spId)) seen.add(spId);
            for (const cid of fam.children || []) walk(cid);
          }
        };
        walk(startPid);
        return seen.size;
      };

      while (globalVisited.size < activeIds.size) {
        // Find unvisited individuals in activeIds who have NO unvisited parents in activeIds
        const candidateRoots = [];
        for (const pid of activeIds) {
          if (globalVisited.has(pid)) continue;
          const p = individuals[pid];
          let hasUnvisitedParent = false;
          for (const fid of p?.famc || []) {
            const fam = families[fid];
            if (!fam) continue;
            if (
              (fam.husband && activeIds.has(fam.husband) && !globalVisited.has(fam.husband)) ||
              (fam.wife && activeIds.has(fam.wife) && !globalVisited.has(fam.wife))
            ) {
              hasUnvisitedParent = true;
              break;
            }
          }
          if (!hasUnvisitedParent) {
            candidateRoots.push(pid);
          }
        }

        const pool =
          candidateRoots.length > 0
            ? candidateRoots
            : Array.from(activeIds).filter((id) => !globalVisited.has(id));
        if (pool.length === 0) break;

        // Score each root by total reachable unvisited family members (grouping siblings with same famc)
        let bestRoot = pool[0];
        let bestScore = -1;
        for (const rId of pool) {
          const rp = individuals[rId];
          const sharedFamcId = rp?.famc?.[0] || null;
          let score = 0;
          if (sharedFamcId && families[sharedFamcId]) {
            for (const sibId of families[sharedFamcId].children || []) {
              if (!globalVisited.has(sibId)) score += countReachableDesc(sibId);
            }
          } else {
            score = countReachableDesc(rId);
          }
          if (score > bestScore) {
            bestScore = score;
            bestRoot = rId;
          }
        }

        const rootPerson = individuals[bestRoot];
        const sharedFamcId = rootPerson?.famc?.[0] || null;
        const sharedFamc = sharedFamcId ? families[sharedFamcId] : null;

        // Determine sibling roots if they share an already-placed parent family
        const rootSiblings = [];
        if (sharedFamc && sharedFamc.children && sharedFamc.children.length > 1) {
          for (const sibId of sharedFamc.children) {
            if (activeIds.has(sibId) && !globalVisited.has(sibId)) {
              rootSiblings.push(sibId);
            }
          }
        }
        if (rootSiblings.length === 0) {
          rootSiblings.push(bestRoot);
        }

        const surnameLabel = rootPerson?.surname || rootPerson?.fullName || "Collaterale";
        let blockTitle = `Ramo ${surnameLabel}`;
        let blockSubtitle = rootPerson?.fullName || "";
        let parentLinkInfo = null;

        if (sharedFamc) {
          const hName = sharedFamc.husband ? individuals[sharedFamc.husband]?.fullName : "";
          const wName = sharedFamc.wife ? individuals[sharedFamc.wife]?.fullName : "";
          const coupleNames = [hName, wName].filter(Boolean).join(" & ");
          if (coupleNames) {
            blockTitle = `Ramo ${surnameLabel}`;
            blockSubtitle = `Discendenti di ${coupleNames}`;
            parentLinkInfo = {
              label: `⬆ Genitori: ${coupleNames}`,
              targetId: sharedFamc.husband || sharedFamc.wife,
            };
          }
        }

        const blk = createBlock(blockTitle, blockSubtitle);
        const subtrees = [];
        for (const sibId of rootSiblings) {
          if (!globalVisited.has(sibId)) {
            subtrees.push(buildDescSubtree(sibId, 0));
          }
        }

        const totalW =
          subtrees.reduce((acc, s) => acc + s.width, 0) + (subtrees.length - 1) * gapX * 1.4;
        let curLeft = -totalW / 2;
        const topBloodCoords = [];

        for (const sub of subtrees) {
          const sc = curLeft + sub.width / 2;
          layoutDescSubtree(sub, sc, 0, blk.place, blk.conns);
          topBloodCoords.push({ x: sub.placedPersonX, y: 0, id: sub.id });
          curLeft += sub.width + gapX * 1.4;
        }

        // If multiple siblings share an already-placed parent couple, connect them with a clean top sibling bus!
        if (topBloodCoords.length > 1 && sharedFamcId) {
          const minTopX = Math.min(...topBloodCoords.map((c) => c.x));
          const maxTopX = Math.max(...topBloodCoords.map((c) => c.x));
          const midTopX = (minTopX + maxTopX) / 2;
          blk.conns.push({
            type: "single-parent",
            famId: sharedFamcId,
            parent: { x: midTopX, y: -gapY * 0.55, id: parentLinkInfo?.targetId || bestRoot },
            children: topBloodCoords,
          });
          if (parentLinkInfo) {
            blk.parentLinkBadge = {
              x: midTopX,
              y: -gapY * 0.55 + cardH / 2 - 6,
              label: parentLinkInfo.label,
              targetId: parentLinkInfo.targetId,
              famId: sharedFamcId,
            };
          }
        } else if (
          subtrees.length === 1 &&
          subtrees[0].spouses.length === 1 &&
          !sharedFamcId
        ) {
          // If the single root's spouse has unvisited parents, place their ancestor tree right above the spouse!
          const spId = subtrees[0].spouses[0].id;
          const spPerson = individuals[spId];
          const spFamcId = spPerson?.famc?.[0] || null;
          if (spFamcId) {
            const spAncTree = buildAncCoupleTree(spFamcId, 1);
            if (spAncTree) {
              const spNode = blk.nodes.get(spId);
              if (spNode) {
                layoutAncCoupleTree(
                  spAncTree,
                  spNode.x,
                  -gapY,
                  [{ x: spNode.x, y: 0, id: spId }],
                  blk.place,
                  blk.conns
                );
              }
            }
          }
        }

        finalizeBlockBounds(blk);
        allBlocks.push(blk);
      }

      // =====================================================================
      // PACK ALL BLOCKS INTO A CLEAN 2D SHELF GRID
      // =====================================================================
      const placedNodes = new Map();
      const connectors = [];
      const branchBoxes = [];
      const parentAnchorByFamId = new Map();
      let committedBlockSeq = 0;

      const shiftAndCommitBlock = (blk, targetLeftX, targetTopY, showFrame = true) => {
        const dx = targetLeftX - blk.minX;
        const dy = targetTopY - blk.minY;
        const blockIndex = committedBlockSeq++;

        for (const [id, n] of blk.nodes.entries()) {
          const finalNode = {
            id,
            x: n.x + dx,
            y: n.y + dy,
            w: n.w,
            h: n.h,
            role: n.role,
            blockIndex,
          };
          placedNodes.set(id, finalNode);
          this.nodePositions.set(id, { x: finalNode.x, y: finalNode.y, w: finalNode.w, h: finalNode.h });
        }

        for (const c of blk.conns) {
          if (c.type === "couple-children" || c.type === "couple-only") {
            connectors.push({
              ...c,
              p1: { x: c.p1.x + dx, y: c.p1.y + dy },
              p2: { x: c.p2.x + dx, y: c.p2.y + dy },
              mid: { x: c.mid.x + dx, y: c.mid.y + dy },
              children: (c.children || []).map((ch) => ({
                x: ch.x + dx,
                y: ch.y + dy,
                id: ch.id,
              })),
            });
          } else if (c.type === "single-parent") {
            connectors.push({
              ...c,
              parent: { x: c.parent.x + dx, y: c.parent.y + dy, id: c.parent.id },
              children: (c.children || []).map((ch) => ({
                x: ch.x + dx,
                y: ch.y + dy,
                id: ch.id,
              })),
            });
          }
        }

        if (blk.parentLinkBadge && blk.parentLinkBadge.famId) {
          parentAnchorByFamId.set(blk.parentLinkBadge.famId, {
            x: blk.parentLinkBadge.x + dx,
            y: blk.parentLinkBadge.y + dy - 13,
            blockIndex,
          });
        }

        if (showFrame) {
          branchBoxes.push({
            x: targetLeftX - 44,
            y: targetTopY - 72,
            w: blk.width + 88,
            h: blk.height + 116,
            title: `${blk.title} (${blk.nodes.size})`,
            subtitle: blk.subtitle,
            parentLinkBadge: blk.parentLinkBadge
              ? {
                  x: blk.parentLinkBadge.x + dx,
                  y: blk.parentLinkBadge.y + dy,
                  label: blk.parentLinkBadge.label,
                  targetId: blk.parentLinkBadge.targetId,
                }
              : null,
          });
        }
      };

      if (allBlocks.length > 0) {
        const primary = allBlocks[0];
        // Center primary block horizontally around x = 0, top at y = 0
        shiftAndCommitBlock(primary, -primary.width / 2, 0, true);

        const majorBranches = allBlocks.slice(1).filter((b) => b.nodes.size >= 3);
        const minorCouples = allBlocks.slice(1).filter((b) => b.nodes.size < 3);

        majorBranches.sort((a, b) => b.nodes.size - a.nodes.size);

        const shelfMaxW = Math.max(7200, Math.min(11500, primary.width));
        const gridLeftStart = -shelfMaxW / 2;
        const blockGapX = 160;
        const blockGapY = 190;

        let curShelfX = gridLeftStart;
        let curShelfY = primary.height + blockGapY;
        let shelfMaxH = 0;

        for (const blk of majorBranches) {
          if (curShelfX > gridLeftStart && curShelfX + blk.width > gridLeftStart + shelfMaxW) {
            curShelfX = gridLeftStart;
            curShelfY += shelfMaxH + blockGapY;
            shelfMaxH = 0;
          }
          shiftAndCommitBlock(blk, curShelfX, curShelfY, true);
          curShelfX += blk.width + blockGapX;
          shelfMaxH = Math.max(shelfMaxH, blk.height);
        }

        if (majorBranches.length > 0) {
          curShelfY += shelfMaxH + blockGapY;
        }

        // Pack minor 1-2 person in-law parent couples neatly in a compact multi-column section at the bottom
        if (minorCouples.length > 0) {
          const sectionStartY = curShelfY;
          let colX = gridLeftStart;
          let rowY = sectionStartY;
          let rowMaxH = 0;
          let maxRightUsed = gridLeftStart;

          for (const blk of minorCouples) {
            if (colX > gridLeftStart && colX + blk.width > gridLeftStart + shelfMaxW) {
              colX = gridLeftStart;
              rowY += rowMaxH + 85;
              rowMaxH = 0;
            }
            shiftAndCommitBlock(blk, colX, rowY, false);
            maxRightUsed = Math.max(maxRightUsed, colX + blk.width);
            colX += blk.width + 95;
            rowMaxH = Math.max(rowMaxH, blk.height);
          }

          const totalMinorPeople = minorCouples.reduce((acc, b) => acc + b.nodes.size, 0);
          branchBoxes.push({
            x: gridLeftStart - 44,
            y: sectionStartY - 72,
            w: Math.max(1200, maxRightUsed - gridLeftStart) + 88,
            h: rowY - sectionStartY + rowMaxH + 116,
            title: `Famiglie Collegate e Genitori di Coniugi (${totalMinorPeople})`,
            subtitle: "Nuclei familiari complementari collegati ai coniugi dell'albero",
            parentLinkBadge: null,
          });
        }
      }

      // =====================================================================
      // INTER-BRANCH CONNECTION LINES (Linking people across different branches!)
      // =====================================================================
      if (this.showCrossLinks) {
        for (const [fid, fam] of Object.entries(families)) {
          const hNode = fam.husband ? placedNodes.get(fam.husband) : null;
          const wNode = fam.wife ? placedNodes.get(fam.wife) : null;
          if (!hNode && !wNode) continue;

          // Determine parent union coordinates and block
          let srcX = 0,
            srcY = 0,
            srcBlock = -1;
          if (hNode && wNode && hNode.blockIndex === wNode.blockIndex) {
            srcX = (hNode.x + wNode.x) / 2;
            srcY = (hNode.y + wNode.y) / 2 + 12;
            srcBlock = hNode.blockIndex;
          } else {
            const pNode = hNode || wNode;
            srcX = pNode.x;
            srcY = pNode.y + cardH / 2;
            srcBlock = pNode.blockIndex;
          }

          // If a secondary branch has a top sibling bus anchored to this parent family, connect once to that anchor!
          const groupAnchor = parentAnchorByFamId.get(fid);
          if (groupAnchor && groupAnchor.blockIndex !== srcBlock) {
            connectors.push({
              type: "cross-branch",
              famId: fid,
              from: { x: srcX, y: srcY, id: fam.husband || fam.wife },
              to: { x: groupAnchor.x, y: groupAnchor.y, id: (fam.children || [])[0] || "" },
              personIds: [fam.husband, fam.wife, ...(fam.children || [])].filter(Boolean),
            });
          }

          // Connect any individual child placed in a different branch (e.g. a spouse whose parents are in another branch)
          for (const cid of fam.children || []) {
            const chNode = placedNodes.get(cid);
            if (!chNode) continue;
            if (
              chNode.blockIndex !== srcBlock &&
              (!groupAnchor || chNode.blockIndex !== groupAnchor.blockIndex)
            ) {
              connectors.push({
                type: "cross-branch",
                famId: fid,
                from: { x: srcX, y: srcY, id: fam.husband || fam.wife },
                to: { x: chNode.x, y: chNode.y - cardH / 2, id: cid },
                personIds: [fam.husband, fam.wife, cid].filter(Boolean),
              });
            }
          }
        }
      }

      const connectedFamIds = new Set(
        connectors.filter((c) => c.type !== "cross-branch").map((c) => c.famId).filter(Boolean)
      );
      this._drawConnectors(connectors, cardW, cardH, branchBoxes);
      this._drawNodes(Array.from(placedNodes.values()), placedNodes, connectedFamIds);
      this._computeBounds(cardW, cardH);
    }

    // =========================================================================
    // 4. UNIFIED GENERATION-ALIGNED FULL TREE ("VISTA COMPLETA")
    //    - Maps 100% of individuals into ONE unified top-down genealogical tree
    //    - Strict chronological generation rows (Antenati at top -> Discendenti at bottom)
    //    - Contour-packed Hourglass blocks + Per-row Interval Pocket Docking
    //      so married-in spouses' parents/ancestors dock directly above/beside them
    //    - Multi-track horizontal corridor bus routing (0 overlapping cards, 0 overlapping lines)
    // =========================================================================
    _renderFullTree() {
      const individuals = this.tree.individuals;
      const families = this.tree.families;

      const cardW = this.compactCards ? COMPACT_W : CARD_W;
      const cardH = this.compactCards ? COMPACT_H : CARD_H;
      const halfW = cardW / 2;
      const halfH = cardH / 2;
      const spouseGap = this.compactCards ? 44 : 58;
      const gapX = this.compactCards ? 26 : 36;
      const gapY = this.compactCards ? 156 : 194;

      let activeIds = new Set(Object.keys(individuals));
      if (this.surnameFilter) {
        const q = this.surnameFilter.toLowerCase();
        const matched = new Set();
        for (const [id, p] of Object.entries(individuals)) {
          if (
            (p.surname || "").toLowerCase().includes(q) ||
            (p.marriedSurname || "").toLowerCase().includes(q)
          ) {
            matched.add(id);
            for (const fid of p.fams || []) {
              const f = families[fid];
              if (f) {
                if (f.husband && individuals[f.husband]) matched.add(f.husband);
                if (f.wife && individuals[f.wife]) matched.add(f.wife);
                for (const cid of f.children || []) {
                  if (individuals[cid]) matched.add(cid);
                }
              }
            }
            for (const fid of p.famc || []) {
              const f = families[fid];
              if (f) {
                if (f.husband && individuals[f.husband]) matched.add(f.husband);
                if (f.wife && individuals[f.wife]) matched.add(f.wife);
              }
            }
          }
        }
        if (matched.size > 0) activeIds = matched;
      }

      const focusId =
        this.focusPersonId && activeIds.has(this.focusPersonId)
          ? this.focusPersonId
          : Array.from(activeIds)[0];
      if (!focusId) return;

      const placedNodes = new Map(); // pid -> { id, x, y, w, h, role }
      const rowSpans = new Map(); // y -> Array<{ minX, maxX }>
      const visitedP = new Set();
      const visitedF = new Set();
      const personQueue = [];

      // --- Contour & Interval Helpers ---
      const mergeBounds = (bA, bB) => {
        const res = new Map();
        for (const [y, s] of bA.entries()) res.set(y, { minX: s.minX, maxX: s.maxX });
        for (const [y, s] of bB.entries()) {
          if (res.has(y)) {
            const cur = res.get(y);
            cur.minX = Math.min(cur.minX, s.minX);
            cur.maxX = Math.max(cur.maxX, s.maxX);
          } else {
            res.set(y, { minX: s.minX, maxX: s.maxX });
          }
        }
        return res;
      };

      const shiftBounds = (b, dx) => {
        const res = new Map();
        for (const [y, s] of b.entries()) {
          res.set(y, { minX: s.minX + dx, maxX: s.maxX + dx });
        }
        return res;
      };

      const shiftNodes = (nodesMap, dx) => {
        const res = new Map();
        for (const [pid, n] of nodesMap.entries()) {
          res.set(pid, { ...n, x: n.x + dx });
        }
        return res;
      };

      const minShift = (leftB, rightB, sep = gapX) => {
        if (!leftB || leftB.size === 0 || !rightB || rightB.size === 0) return 0;
        let shift = null;
        for (const [y, rSpan] of rightB.entries()) {
          if (leftB.has(y)) {
            const lSpan = leftB.get(y);
            const needed = lSpan.maxX + sep - rSpan.minX;
            if (shift === null || needed > shift) shift = needed;
          }
        }
        if (shift === null) {
          let maxL = -Infinity;
          let minR = Infinity;
          for (const s of leftB.values()) maxL = Math.max(maxL, s.maxX);
          for (const s of rightB.values()) minR = Math.min(minR, s.minX);
          shift = maxL + sep - minR;
        }
        return shift;
      };

      // Docks a block of nodes at the exact closest horizontal offset `bestDx` to `desiredDx`
      // where none of its per-row contours overlap any already-occupied interval on that row.
      const commitBlock = (nodesMap, desiredDx = 0) => {
        if (!nodesMap || nodesMap.size === 0) return;

        const blockB = new Map();
        for (const n of nodesMap.values()) {
          const cur = blockB.get(n.y);
          const l = n.x - halfW;
          const r = n.x + halfW;
          if (cur) {
            cur.minX = Math.min(cur.minX, l);
            cur.maxX = Math.max(cur.maxX, r);
          } else {
            blockB.set(n.y, { minX: l, maxX: r });
          }
        }

        // Compute forbidden dx intervals across all rows of blockB
        const margin = gapX * 1.25;
        const forbidden = [];
        for (const [y, bSpan] of blockB.entries()) {
          const occList = rowSpans.get(y);
          if (!occList) continue;
          for (const occ of occList) {
            const fMin = occ.minX - bSpan.maxX - margin;
            const fMax = occ.maxX - bSpan.minX + margin;
            if (fMin < fMax) forbidden.push({ min: fMin, max: fMax });
          }
        }

        let bestDx = desiredDx;
        if (forbidden.length > 0) {
          forbidden.sort((a, b) => a.min - b.min);
          const merged = [forbidden[0]];
          for (let i = 1; i < forbidden.length; i++) {
            const last = merged[merged.length - 1];
            const cur = forbidden[i];
            if (cur.min <= last.max + 0.5) {
              last.max = Math.max(last.max, cur.max);
            } else {
              merged.push({ min: cur.min, max: cur.max });
            }
          }
          for (const iv of merged) {
            if (desiredDx > iv.min && desiredDx < iv.max) {
              const leftCand = iv.min - 1;
              const rightCand = iv.max + 1;
              bestDx =
                Math.abs(desiredDx - leftCand) <= Math.abs(rightCand - desiredDx)
                  ? leftCand
                  : rightCand;
              break;
            }
          }
        }

        for (const [pid, n] of nodesMap.entries()) {
          const finalX = n.x + bestDx;
          const nodeObj = {
            id: pid,
            x: finalX,
            y: n.y,
            w: cardW,
            h: cardH,
            role: pid === focusId ? "focus" : "relative",
          };
          placedNodes.set(pid, nodeObj);
          this.nodePositions.set(pid, { x: finalX, y: n.y, w: cardW, h: cardH });
          personQueue.push(pid);
        }

        for (const [y, bSpan] of blockB.entries()) {
          if (!rowSpans.has(y)) rowSpans.set(y, []);
          rowSpans.get(y).push({ minX: bSpan.minX + bestDx, maxX: bSpan.maxX + bestDx });
        }
      };

      // --- 1. Contour-Packed Descendant Subtree Builder ---
      const buildContourDesc = (pid, y) => {
        if (!pid || !activeIds.has(pid) || visitedP.has(pid)) {
          return { nodes: new Map(), bounds: new Map(), anchorX: 0 };
        }
        visitedP.add(pid);
        const p = individuals[pid];
        const famsList = (p?.fams || []).filter((fid) => families[fid]);

        const spouses = [];
        const childIds = [];
        for (const fid of famsList) {
          visitedF.add(fid);
          const fam = families[fid];
          const spId = fam.husband === pid ? fam.wife : fam.husband;
          if (spId && activeIds.has(spId) && !visitedP.has(spId)) {
            visitedP.add(spId);
            spouses.push({ spId, fid });
          }
          for (const cid of fam.children || []) {
            if (activeIds.has(cid) && !visitedP.has(cid)) {
              childIds.push(cid);
            }
          }
        }

        const nCards = 1 + spouses.length;
        const coupleW = nCards * cardW + Math.max(0, nCards - 1) * spouseGap;

        const childSubs = [];
        for (const cid of childIds) {
          if (!visitedP.has(cid)) {
            const sub = buildContourDesc(cid, y + gapY);
            if (sub.nodes.size > 0) childSubs.push(sub);
          }
        }

        const nodes = new Map();
        let bounds = new Map();

        if (childSubs.length > 0) {
          let accNodes = childSubs[0].nodes;
          let accBounds = childSubs[0].bounds;
          const anchors = [childSubs[0].anchorX];

          for (let i = 1; i < childSubs.length; i++) {
            const cSub = childSubs[i];
            const dx = minShift(accBounds, cSub.bounds, gapX);
            const sNodes = shiftNodes(cSub.nodes, dx);
            const sBounds = shiftBounds(cSub.bounds, dx);
            for (const [k, v] of sNodes.entries()) accNodes.set(k, v);
            accBounds = mergeBounds(accBounds, sBounds);
            anchors.push(cSub.anchorX + dx);
          }

          const midAnchor = (anchors[0] + anchors[anchors.length - 1]) / 2;
          accNodes = shiftNodes(accNodes, -midAnchor);
          accBounds = shiftBounds(accBounds, -midAnchor);
          for (const [k, v] of accNodes.entries()) nodes.set(k, v);
          bounds = accBounds;
        }

        if (spouses.length === 0) {
          nodes.set(pid, { x: 0, y });
        } else if (spouses.length === 1) {
          const spId = spouses[0].spId;
          const fam = families[spouses[0].fid];
          const pidLeft = fam.husband === pid || (p?.sex === "M" && fam.wife === spId);
          if (pidLeft) {
            nodes.set(pid, { x: -coupleW / 2 + halfW, y });
            nodes.set(spId, { x: coupleW / 2 - halfW, y });
          } else {
            nodes.set(spId, { x: -coupleW / 2 + halfW, y });
            nodes.set(pid, { x: coupleW / 2 - halfW, y });
          }
        } else {
          let curX = -coupleW / 2 + halfW;
          nodes.set(pid, { x: curX, y });
          for (const sp of spouses) {
            curX += cardW + spouseGap;
            nodes.set(sp.spId, { x: curX, y });
          }
        }

        const rowB = new Map([[y, { minX: -coupleW / 2, maxX: coupleW / 2 }]]);
        bounds = mergeBounds(bounds, rowB);
        return { nodes, bounds, anchorX: nodes.get(pid)?.x || 0 };
      };

      // --- 2. Immediate Parent Couple Builder for Hourglass ---
      const buildImmediateParents = (fid, y) => {
        if (!fid || !families[fid] || visitedF.has(fid)) {
          return { nodes: new Map(), bounds: new Map() };
        }
        visitedF.add(fid);
        const fam = families[fid];
        const hId =
          fam.husband && activeIds.has(fam.husband) && !visitedP.has(fam.husband)
            ? fam.husband
            : null;
        const wId =
          fam.wife && activeIds.has(fam.wife) && !visitedP.has(fam.wife) ? fam.wife : null;

        if (!hId && !wId) {
          return { nodes: new Map(), bounds: new Map() };
        }
        if (hId) visitedP.add(hId);
        if (wId) visitedP.add(wId);

        const nodes = new Map();
        let bounds = new Map();

        if (hId && wId) {
          const hx = -(cardW + spouseGap) / 2;
          const wx = (cardW + spouseGap) / 2;
          nodes.set(hId, { x: hx, y });
          nodes.set(wId, { x: wx, y });
          bounds.set(y, { minX: hx - halfW, maxX: wx + halfW });
        } else {
          const singleId = hId || wId;
          nodes.set(singleId, { x: 0, y });
          bounds.set(y, { minX: -halfW, maxX: halfW });
        }
        return { nodes, bounds };
      };

      // --- 3. Hourglass Family Block Builder (Parents at childY - gapY + Children/Descendants at childY..) ---
      const makeHourglass = (fid, childY) => {
        const fam = families[fid];
        if (!fam) return { nodes: new Map(), bounds: new Map() };

        const childSubs = [];
        for (const cid of fam.children || []) {
          if (activeIds.has(cid) && !visitedP.has(cid)) {
            const sub = buildContourDesc(cid, childY);
            if (sub.nodes.size > 0) childSubs.push(sub);
          }
        }

        const nodes = new Map();
        let bounds = new Map();

        if (childSubs.length > 0) {
          let accNodes = childSubs[0].nodes;
          let accBounds = childSubs[0].bounds;
          const anchors = [childSubs[0].anchorX];

          for (let i = 1; i < childSubs.length; i++) {
            const cSub = childSubs[i];
            const dx = minShift(accBounds, cSub.bounds, gapX);
            const sNodes = shiftNodes(cSub.nodes, dx);
            const sBounds = shiftBounds(cSub.bounds, dx);
            for (const [k, v] of sNodes.entries()) accNodes.set(k, v);
            accBounds = mergeBounds(accBounds, sBounds);
            anchors.push(cSub.anchorX + dx);
          }

          const midAnchor = (anchors[0] + anchors[anchors.length - 1]) / 2;
          accNodes = shiftNodes(accNodes, -midAnchor);
          accBounds = shiftBounds(accBounds, -midAnchor);
          for (const [k, v] of accNodes.entries()) nodes.set(k, v);
          bounds = accBounds;
        }

        const par = buildImmediateParents(fid, childY - gapY);
        if (par.nodes.size > 0) {
          for (const [k, v] of par.nodes.entries()) nodes.set(k, v);
          bounds = mergeBounds(bounds, par.bounds);
        }

        return { nodes, bounds };
      };

      // --- 4. Seed & Iteratively Dock All Family Branches in Chronological Rows ---
      const focusP = individuals[focusId];
      const seedFamc = (focusP?.famc || []).find((fid) => families[fid]);
      if (seedFamc) {
        const hb = makeHourglass(seedFamc, 0);
        const focusLocalX = hb.nodes.get(focusId)?.x || 0;
        commitBlock(hb.nodes, -focusLocalX);
      } else {
        const sub = buildContourDesc(focusId, 0);
        commitBlock(sub.nodes, -sub.anchorX);
      }

      const drainQueue = () => {
        while (personQueue.length > 0) {
          const pid = personQueue.shift();
          const pPos = placedNodes.get(pid);
          const p = individuals[pid];
          if (!pPos || !p) continue;

          // Dock unvisited parent/sibling hourglass blocks right above/beside pid
          for (const fid of p.famc || []) {
            if (!visitedF.has(fid) && families[fid]) {
              const hb = makeHourglass(fid, pPos.y);
              if (hb.nodes.size > 0) {
                commitBlock(hb.nodes, pPos.x);
              }
            }
          }

          // Dock unvisited secondary marriages & their children/spouses beside pid
          for (const fid of p.fams || []) {
            if (!visitedF.has(fid) && families[fid]) {
              const hb = makeHourglass(fid, pPos.y + gapY);
              if (hb.nodes.size > 0) {
                const fam = families[fid];
                const spId = fam.husband === pid ? fam.wife : fam.husband;
                const spLocal = spId ? hb.nodes.get(spId) : null;
                const desiredDx = spLocal
                  ? pPos.x + cardW + spouseGap - spLocal.x
                  : pPos.x;
                commitBlock(hb.nodes, desiredDx);
              }
            }
          }
        }
      };

      drainQueue();

      // Place any remaining disconnected individuals on row 0
      for (const pid of activeIds) {
        if (!visitedP.has(pid)) {
          const p = individuals[pid];
          const fId = (p?.famc || []).find((f) => families[f] && !visitedF.has(f));
          if (fId) {
            const hb = makeHourglass(fId, 0);
            commitBlock(hb.nodes, 0);
          } else {
            const sub = buildContourDesc(pid, 0);
            commitBlock(sub.nodes, 0);
          }
          drainQueue();
        }
      }

      // --- 5. Build Connectors for All Families ---
      const connectors = [];
      const connectedFamIds = new Set();

      for (const [fid, fam] of Object.entries(families)) {
        const hPos = fam.husband ? placedNodes.get(fam.husband) : null;
        const wPos = fam.wife ? placedNodes.get(fam.wife) : null;
        if (!hPos && !wPos) continue;

        const mEvent = (fam.events || []).find((e) => e.type === "MARR");
        const mYear = mEvent?.date ? (mEvent.date.match(/\b(\d{4})\b/) || [])[1] || "" : "";

        const isAdjacentCouple =
          hPos &&
          wPos &&
          Math.abs(hPos.y - wPos.y) < 5 &&
          Math.abs(hPos.x - wPos.x) <= cardW + spouseGap + 30;

        // If spouses were placed far apart due to a cousin-marriage cycle, connect them with a curve
        if (hPos && wPos && !isAdjacentCouple && this.showCrossLinks) {
          connectors.push({
            type: "cross-branch",
            famId: fid,
            personIds: [fam.husband, fam.wife],
            from: { x: hPos.x, y: hPos.y },
            to: { x: wPos.x, y: wPos.y },
          });
        }

        const placedChildren = (fam.children || [])
          .map((cid) => placedNodes.get(cid))
          .filter(Boolean);

        if (isAdjacentCouple) {
          connectedFamIds.add(fid);
          const leftP = hPos.x <= wPos.x ? hPos : wPos;
          const rightP = hPos.x <= wPos.x ? wPos : hPos;
          const midX = (leftP.x + rightP.x) / 2;
          const midY = leftP.y;

          const sameStepChildren = [];
          for (const ch of placedChildren) {
            if (Math.abs(ch.y - (midY + gapY)) < 10) {
              sameStepChildren.push({ x: ch.x, y: ch.y });
            } else if (this.showCrossLinks) {
              connectors.push({
                type: "cross-branch",
                famId: fid,
                personIds: [fam.husband, fam.wife, ch.id].filter(Boolean),
                from: { x: midX, y: midY + halfH },
                to: { x: ch.x, y: ch.y - halfH },
              });
            }
          }

          if (sameStepChildren.length > 0) {
            connectors.push({
              type: "couple-children",
              famId: fid,
              p1: { x: leftP.x + halfW, y: leftP.y },
              p2: { x: rightP.x - halfW, y: rightP.y },
              mid: { x: midX, y: midY },
              marriageYear: mYear,
              children: sameStepChildren,
            });
          } else {
            connectors.push({
              type: "couple-only",
              famId: fid,
              p1: { x: leftP.x + halfW, y: leftP.y },
              p2: { x: rightP.x - halfW, y: rightP.y },
              mid: { x: midX, y: midY },
              marriageYear: mYear,
            });
          }
        } else {
          // Single parent or cycle-separated couple
          connectedFamIds.add(fid);
          if (placedChildren.length > 0) {
            const avgChX =
              placedChildren.reduce((acc, c) => acc + c.x, 0) / placedChildren.length;
            let primaryP = hPos || wPos;
            if (hPos && wPos) {
              primaryP =
                Math.abs(hPos.x - avgChX) <= Math.abs(wPos.x - avgChX) ? hPos : wPos;
            }

            const sameStepChildren = [];
            for (const ch of placedChildren) {
              if (Math.abs(ch.y - (primaryP.y + gapY)) < 10) {
                sameStepChildren.push({ x: ch.x, y: ch.y });
              } else if (this.showCrossLinks) {
                connectors.push({
                  type: "cross-branch",
                  famId: fid,
                  personIds: [primaryP.id, ch.id],
                  from: { x: primaryP.x, y: primaryP.y + halfH },
                  to: { x: ch.x, y: ch.y - halfH },
                });
              }
            }

            if (sameStepChildren.length > 0) {
              connectors.push({
                type: "single-parent",
                famId: fid,
                parent: { x: primaryP.x, y: primaryP.y },
                children: sameStepChildren,
              });
            }
          }
        }
      }

      // Compute generation swimlane bands for visual orientation
      this._computeBounds(cardW, cardH);
      const genBands = [];
      const sortedYs = Array.from(rowSpans.keys()).sort((a, b) => a - b);
      const focusY = placedNodes.get(focusId)?.y || 0;
      for (const y of sortedYs) {
        const genNum = Math.round((y - focusY) / gapY);
        let genLabel = `Generazione ${genNum > 0 ? "+" + genNum : genNum}`;
        if (genNum === 0) genLabel = "Generazione 0 (Principale)";
        else if (genNum === -1) genLabel = "Genitori (-1)";
        else if (genNum === -2) genLabel = "Nonni (-2)";
        else if (genNum === -3) genLabel = "Bisnonni (-3)";
        else if (genNum === -4) genLabel = "Trisavoli (-4)";
        else if (genNum < -4) genLabel = `Antenati (${genNum}ª gen.)`;
        else if (genNum === 1) genLabel = "Figli (+1)";
        else if (genNum === 2) genLabel = "Nipoti (+2)";
        genBands.push({
          y,
          label: genLabel,
          minX: this.bounds.minX,
          maxX: this.bounds.maxX,
        });
      }

      this._drawConnectors(connectors, cardW, cardH, [], genBands);
      this._drawNodes(Array.from(placedNodes.values()), placedNodes, connectedFamIds);
    }

    _highlightPersonCrossLinks(personId, active) {
      if (!this.linksLayer) return;
      const p = personId ? this.tree?.individuals?.[personId] : null;
      const selP = this.selectedPersonId ? this.tree?.individuals?.[this.selectedPersonId] : null;

      const activeFamSet = new Set();
      if (active && p) {
        for (const fid of p.famc || []) activeFamSet.add(fid);
        for (const fid of p.fams || []) activeFamSet.add(fid);
      }
      if (selP) {
        for (const fid of selP.famc || []) activeFamSet.add(fid);
        for (const fid of selP.fams || []) activeFamSet.add(fid);
      }

      this.linksLayer.querySelectorAll(".cross-branch-link").forEach((el) => {
        const ids = (el.dataset.personIds || "").split(",");
        const isSelected =
          this.selectedPersonId && ids.includes(this.selectedPersonId);
        if ((active && ids.includes(personId)) || isSelected) {
          el.classList.add("active-cross-link");
        } else {
          el.classList.remove("active-cross-link");
        }
      });

      this.linksLayer.querySelectorAll(".tree-link[data-fam-id]").forEach((el) => {
        const fid = el.dataset.famId;
        if (fid && activeFamSet.has(fid)) {
          el.classList.add("active-fam-link");
        } else {
          el.classList.remove("active-fam-link");
        }
      });
    }

    // =========================================================================
    // DRAWING CONNECTORS (SMOOTH ROUNDED MYHERITAGE CORNERS), NODES & BADGES
    // =========================================================================
    _drawConnectors(connectors, cardW, cardH, branchBoxes = [], genBands = []) {
      const halfH = cardH / 2;
      let html = "";
      let badgesHtml = "";

      // Render subtle horizontal generation swimlanes in Full Tree mode
      for (const band of genBands) {
        const lineY = band.y - halfH - 28;
        html += `
          <g class="gen-swimlane">
            <line x1="${band.minX.toFixed(1)}" y1="${lineY.toFixed(1)}"
                  x2="${band.maxX.toFixed(1)}" y2="${lineY.toFixed(1)}"
                  class="gen-swimlane-line" />
            <text x="${(band.minX + 24).toFixed(1)}" y="${(band.y + 5).toFixed(1)}"
                  class="gen-swimlane-label">${escapeXml(band.label)}</text>
            <text x="${(band.maxX - 24).toFixed(1)}" y="${(band.y + 5).toFixed(1)}"
                  text-anchor="end" class="gen-swimlane-label">${escapeXml(band.label)}</text>
          </g>
        `;
      }

      // Render branch section frames for Branches Tree mode
      for (const box of branchBoxes) {
        html += `
          <g class="branch-group-frame">
            <rect x="${box.x.toFixed(1)}" y="${box.y.toFixed(1)}"
                  width="${box.w.toFixed(1)}" height="${box.h.toFixed(1)}"
                  rx="20" class="branch-group-box" />
            <text x="${(box.x + 24).toFixed(1)}" y="${(box.y + 30).toFixed(1)}" class="branch-group-title">${escapeXml(
          box.title
        )}</text>
            ${
              box.subtitle
                ? `<text x="${(box.x + 24).toFixed(1)}" y="${(box.y + 49).toFixed(1)}" class="branch-group-subtitle">${escapeXml(
                    box.subtitle
                  )}</text>`
                : ""
            }
          </g>
        `;
        if (box.parentLinkBadge) {
          const pb = box.parentLinkBadge;
          const pillW = Math.min(340, Math.max(150, pb.label.length * 6.8 + 24));
          badgesHtml += `
            <g class="parent-link-pill" data-target-id="${escapeXml(pb.targetId || "")}"
               transform="translate(${pb.x.toFixed(1)}, ${pb.y.toFixed(1)})" style="cursor:pointer">
              <rect x="${(-pillW / 2).toFixed(1)}" y="-13" width="${pillW.toFixed(1)}" height="24" rx="12" class="marriage-pill" />
              <text y="3" text-anchor="middle" class="marriage-pill-text">${escapeXml(pb.label)}</text>
            </g>
          `;
        }
      }

      // Sort connectors so narrower local family spans get Track 0 closest to parents,
      // and wider docked-pocket connectors get clean lower tracks in the corridor.
      const getConnectorSpan = (c) => {
        if (c.type === "couple-children" && c.children?.length > 0) {
          const xs = [c.mid.x, ...c.children.map((ch) => ch.x)];
          return Math.max(...xs) - Math.min(...xs);
        }
        if (c.type === "single-parent" && c.children?.length > 0) {
          const xs = [c.parent.x, ...c.children.map((ch) => ch.x)];
          return Math.max(...xs) - Math.min(...xs);
        }
        return 0;
      };
      const sortedConnectors = [...connectors].sort(
        (a, b) => getConnectorSpan(a) - getConnectorSpan(b)
      );

      // Allocate vertical bus tracks per parent row Y so two horizontal buses NEVER overlap!
      const tracksByRow = new Map();
      const getTrackOffset = (parentY, dropX, children) => {
        const rowKey = Math.round(parentY / 10) * 10;
        if (!tracksByRow.has(rowKey)) tracksByRow.set(rowKey, []);
        const tracks = tracksByRow.get(rowKey);

        const allXs = [dropX, ...children.map((ch) => ch.x)];
        const minX = Math.min(...allXs) - 14;
        const maxX = Math.max(...allXs) + 14;

        if (maxX - minX <= 30) return 0; // Purely vertical drop needs no horizontal bus separation

        let tIdx = 0;
        while (tIdx < tracks.length) {
          const conflict = tracks[tIdx].some((iv) => !(maxX < iv.minX || minX > iv.maxX));
          if (!conflict) break;
          tIdx++;
        }
        if (tIdx === tracks.length) tracks.push([]);
        tracks[tIdx].push({ minX, maxX });
        return tIdx * 8;
      };

      for (const c of sortedConnectors) {
        if (c.type === "cross-branch") {
          const dy = c.to.y - c.from.y;
          const ctrlOffset = Math.max(110, Math.min(420, Math.abs(dy) * 0.42));
          const c1y = dy >= 0 ? c.from.y + ctrlOffset : c.from.y - ctrlOffset;
          const c2y = dy >= 0 ? c.to.y - ctrlOffset : c.to.y + ctrlOffset;
          const d = `M ${c.from.x.toFixed(1)} ${c.from.y.toFixed(1)} C ${c.from.x.toFixed(
            1
          )} ${c1y.toFixed(1)}, ${c.to.x.toFixed(1)} ${c2y.toFixed(1)}, ${c.to.x.toFixed(
            1
          )} ${c.to.y.toFixed(1)}`;
          const pIds = (c.personIds || []).join(",");
          const isSelectedLink =
            this.selectedPersonId && (c.personIds || []).includes(this.selectedPersonId);
          html += `
            <g class="cross-branch-group">
              <path class="cross-branch-link ${
                isSelectedLink ? "active-cross-link" : ""
              }" data-person-ids="${escapeXml(pIds)}" d="${d}" />
              <circle cx="${c.from.x.toFixed(1)}" cy="${c.from.y.toFixed(
            1
          )}" r="4.5" class="cross-branch-dot" />
              <circle cx="${c.to.x.toFixed(1)}" cy="${c.to.y.toFixed(
            1
          )}" r="4.5" class="cross-branch-dot" />
            </g>
          `;
          continue;
        }

        const isHighlighted =
          this.kinshipHighlight && c.famId && this.kinshipHighlight.familyIds.has(c.famId);
        const famAttr = c.famId ? `data-fam-id="${escapeXml(c.famId)}"` : "";
        const strokeClass = `tree-link ${isHighlighted ? "kinship-link" : ""}`;

        if (c.type === "couple-only" || c.type === "couple-children") {
          // Horizontal line between spouses
          html += `<path class="${strokeClass} marriage-line" ${famAttr} d="M ${c.p1.x} ${c.p1.y} L ${c.p2.x} ${c.p2.y}" />`;

          if (c.marriageYear) {
            const badgeW = 56;
            badgesHtml += `
              <g class="marriage-badge" transform="translate(${c.mid.x}, ${c.mid.y - 16})" filter="url(#card-shadow)">
                <rect x="${-badgeW / 2}" y="-10" width="${badgeW}" height="20" rx="10" class="marriage-pill" />
                <text y="3.5" text-anchor="middle" class="marriage-pill-text">💍 ${escapeXml(
                  c.marriageYear
                )}</text>
              </g>
            `;
          }

          if (c.type === "couple-children" && c.children.length > 0) {
            const trackOffset = getTrackOffset(c.mid.y, c.mid.x, c.children);
            const busY = c.mid.y + halfH + 22 + trackOffset;
            for (const ch of c.children) {
              const d = buildRoundedDropPath(c.mid.x, c.mid.y, busY, ch.x, ch.y - halfH, 12);
              html += `<path class="${strokeClass}" ${famAttr} d="${d}" />`;
            }
          }
        } else if (c.type === "single-parent" && c.children.length > 0) {
          const trackOffset = getTrackOffset(c.parent.y, c.parent.x, c.children);
          const busY = c.parent.y + halfH + 22 + trackOffset;
          for (const ch of c.children) {
            const d = buildRoundedDropPath(
              c.parent.x,
              c.parent.y + halfH,
              busY,
              ch.x,
              ch.y - halfH,
              12
            );
            html += `<path class="${strokeClass}" ${famAttr} d="${d}" />`;
          }
        }
      }

      this.linksLayer.innerHTML = html;
      if (this.badgesLayer) {
        this.badgesLayer.innerHTML = badgesHtml;
        this.badgesLayer.querySelectorAll(".parent-link-pill").forEach((el) => {
          el.addEventListener("click", (e) => {
            if (this.panMoved) return;
            e.stopPropagation();
            const tid = el.dataset.targetId;
            if (tid) {
              this.centerOnPerson(tid, 0.85, true);
              if (this.callbacks.onSelectPerson) this.callbacks.onSelectPerson(tid);
            }
          });
        });
      }
    }

    _drawKinshipOverlay() {
      if (!this.kinshipHighlight || !this.kinshipHighlight.orderedIds) return;
      const ids = this.kinshipHighlight.orderedIds;
      const pts = ids.map((id) => this.nodePositions.get(id)).filter(Boolean);
      if (pts.length < 2) return;

      let d = `M ${pts[0].x} ${pts[0].y}`;
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const cur = pts[i];
        const midY = (prev.y + cur.y) / 2;
        d += ` C ${prev.x} ${midY}, ${cur.x} ${midY}, ${cur.x} ${cur.y}`;
      }

      this.kinshipLayer.innerHTML = `
        <path d="${d}" class="kinship-glow-bg" filter="url(#glow-highlight)" />
        <path d="${d}" class="kinship-glow-line" />
      `;
    }

    _hasHiddenBranch(personId, placedNodes, connectedFamIds = null) {
      if (!placedNodes) return { parents: false, family: false };
      const p = this.tree.individuals[personId];
      if (!p) return { parents: false, family: false };

      let hiddenParents = false;
      for (const fid of p.famc || []) {
        const fam = this.tree.families[fid];
        if (!fam) continue;
        const hasExistingParent =
          (fam.husband && this.tree.individuals[fam.husband]) ||
          (fam.wife && this.tree.individuals[fam.wife]);
        if (
          (fam.husband && this.tree.individuals[fam.husband] && !placedNodes.has(fam.husband)) ||
          (fam.wife && this.tree.individuals[fam.wife] && !placedNodes.has(fam.wife)) ||
          (hasExistingParent && connectedFamIds && !connectedFamIds.has(fid))
        ) {
          hiddenParents = true;
          break;
        }
      }

      let hiddenFamily = false;
      for (const fid of p.fams || []) {
        const fam = this.tree.families[fid];
        if (!fam) continue;
        const spId = fam.husband === personId ? fam.wife : fam.husband;
        if (spId && this.tree.individuals[spId] && !placedNodes.has(spId)) {
          hiddenFamily = true;
          break;
        }
        for (const cid of fam.children || []) {
          if (this.tree.individuals[cid] && !placedNodes.has(cid)) {
            hiddenFamily = true;
            break;
          }
        }
        if (
          !hiddenFamily &&
          connectedFamIds &&
          !connectedFamIds.has(fid) &&
          ((spId && this.tree.individuals[spId]) || (fam.children && fam.children.length > 0))
        ) {
          hiddenFamily = true;
          break;
        }
      }

      return { parents: hiddenParents, family: hiddenFamily };
    }

    _drawNodes(nodes, placedNodes = null, connectedFamIds = null) {
      const hasKinship = Boolean(this.kinshipHighlight);

      for (const n of nodes) {
        const p = this.tree.individuals[n.id];
        if (!p) continue;

        const isSelected = this.selectedPersonId === n.id;
        const isFocus = this.focusPersonId === n.id;
        const isInKinship = hasKinship && this.kinshipHighlight.personIds.has(n.id);
        const isMrca = hasKinship && this.kinshipHighlight.commonAncestorIds.has(n.id);
        const isDimmed = hasKinship && !isInKinship;

        const hiddenInfo = this._hasHiddenBranch(n.id, placedNodes, connectedFamIds);

        const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
        g.setAttribute("transform", `translate(${n.x - n.w / 2}, ${n.y - n.h / 2})`);
        g.setAttribute(
          "class",
          [
            "person-node",
            `sex-${(p.sex || "U").toLowerCase()}`,
            isSelected ? "selected" : "",
            isFocus ? "is-focus" : "",
            isInKinship ? "kinship-node" : "",
            isMrca ? "mrca-node" : "",
            isDimmed ? "dimmed-node" : "",
          ]
            .filter(Boolean)
            .join(" ")
        );
        g.dataset.personId = n.id;

        const years = getLifeYears(p);
        const dispGiven =
          (p.givenName || p.fullName).length > 18
            ? (p.givenName || p.fullName).slice(0, 17) + "…"
            : p.givenName || p.fullName;
        const dispSurname =
          (p.surname || "").length > 18 ? (p.surname || "").slice(0, 17) + "…" : p.surname || "";

        const safeId = n.id.replace(/[^a-zA-Z0-9]/g, "");
        const clipId = `avatar-clip-${safeId}`;
        const cardClipId = `card-clip-${safeId}`;
        const avatarR = this.compactCards ? 20 : 26;
        const avatarCx = this.compactCards ? 28 : 36;
        const avatarCy = n.h / 2;
        const textX = this.compactCards ? 55 : 70;
        const deceased = isPersonDeceased(p);

        const avatarSrc = p.primaryPhoto || getDefaultAvatarUrl(p.sex);
        const avatarRingClass = p.primaryPhoto ? "avatar-ring" : "avatar-fallback";
        const avatarMarkup = `
          <clipPath id="${clipId}">
            <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR}" />
          </clipPath>
          <image href="${escapeXml(avatarSrc)}"
                 x="${avatarCx - avatarR}" y="${avatarCy - avatarR}"
                 width="${avatarR * 2}" height="${avatarR * 2}"
                 preserveAspectRatio="xMidYMid slice"
                 clip-path="url(#${clipId})" />
          <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR + 0.75}" class="${avatarRingClass}" fill="none" />
        `;

        // Top-left black mourning corner ribbon for deceased individuals
        let mourningRibbonMarkup = "";
        if (deceased) {
          const r1 = this.compactCards ? 8 : 10;
          const r2 = this.compactCards ? 16 : 20;
          mourningRibbonMarkup = `
            <clipPath id="${cardClipId}">
              <rect x="1" y="1" width="${n.w - 2}" height="${n.h - 2}" rx="9" />
            </clipPath>
            <g clip-path="url(#${cardClipId})" class="mourning-ribbon-group">
              <title>Deceduto/a</title>
              <polygon points="0,${r1} ${r1},0 ${r2},0 0,${r2}" class="mourning-ribbon" />
            </g>
          `;
        }

        // MyHeritage-style Hidden Branch Indicator above the card (`[▪-▪]`)
        // Shows whenever a person has parents/ancestors or additional family not currently visible
        let hiddenBranchMarkup = "";
        if (hiddenInfo.parents || hiddenInfo.family) {
          const bx = n.w - 38;
          hiddenBranchMarkup = `
            <g class="node-action-btn hidden-branch-indicator" transform="translate(${bx}, -22)" data-action="focus">
              <title>Questa persona ha un ramo familiare aggiuntivo non visibile — Clicca per espandere l'albero di ${escapeXml(
                p.fullName
              )}</title>
              <line x1="16" y1="12" x2="16" y2="22" class="branch-ind-line" />
              <line x1="6" y1="7" x2="26" y2="7" class="branch-ind-line" />
              <line x1="6" y1="7" x2="6" y2="12" class="branch-ind-line" />
              <line x1="26" y1="7" x2="26" y2="12" class="branch-ind-line" />
              <rect x="0" y="0" width="13" height="9" rx="3" class="branch-ind-box" />
              <rect x="19" y="0" width="13" height="9" rx="3" class="branch-ind-box" />
            </g>
          `;
        }

        // MyHeritage-style bottom '+' tab to quickly add a relative
        const bottomAddTabMarkup = `
          <g class="node-action-btn bottom-add-tab" transform="translate(${n.w / 2}, ${n.h})" data-action="add-rel">
            <title>Aggiungi familiare a ${escapeXml(p.fullName)}</title>
            <path d="M -22 0 Q -14 0 -10 11 Q -7 16 0 16 Q 7 16 10 11 Q 14 0 22 0 Z" class="add-tab-bg" />
            <text x="0" y="12" text-anchor="middle" class="add-tab-plus">+</text>
          </g>
        `;

        // Top-right green pivot button (like MyHeritage's green cycle icon) & bottom-right edit pencil
        const cornerIconsMarkup = `
          <g class="node-action-btn pivot-icon-btn" transform="translate(${n.w - 24}, 8)" data-action="focus">
            <title>Centra l'albero su ${escapeXml(p.fullName)}</title>
            <circle cx="8" cy="8" r="8.5" class="pivot-circle ${isFocus ? "active-focus" : ""}" />
            <text x="8" y="11.5" text-anchor="middle" class="pivot-symbol">↻</text>
          </g>
          <g class="node-action-btn edit-icon-btn" transform="translate(${n.w - 22}, ${n.h - 21})" data-action="edit">
            <title>Modifica scheda di ${escapeXml(p.fullName)}</title>
            <text x="7" y="12" text-anchor="middle" class="edit-pencil">✎</text>
          </g>
        `;

        let mrcaBadgeMarkup = "";
        const isAiUnverified = typeof p.notes === "string" && p.notes.includes("[DA VERIFICARE");
        const badgeX = deceased ? 22 : 10;
        if (isMrca) {
          mrcaBadgeMarkup = `
            <rect x="${badgeX}" y="-11" width="104" height="19" rx="9.5" class="mrca-badge-rect" />
            <text x="${badgeX + 52}" y="2" text-anchor="middle" class="mrca-badge-text">★ Antenato Comune</text>
          `;
        } else if (isAiUnverified) {
          mrcaBadgeMarkup = `
            <g class="ai-verify-badge">
              <title>Trovato automaticamente nell'Archivio di Palma di Montechiaro — clicca sulla scheda e poi su "Segna verificato"</title>
              <rect x="${badgeX}" y="-11" width="96" height="18" rx="9" fill="#fef3c7" stroke="#d97706" stroke-width="1.3" />
              <text x="${badgeX + 48}" y="1.5" text-anchor="middle" font-size="9.5" font-weight="700" fill="#92400e">✦ Da verificare</text>
            </g>
          `;
        }

        g.innerHTML = `
          ${hiddenBranchMarkup}
          ${bottomAddTabMarkup}
          <rect x="0" y="0" width="${n.w}" height="${n.h}" rx="10" class="card-bg" filter="url(#card-shadow)" />
          ${mourningRibbonMarkup}
          ${avatarMarkup}
          <text x="${textX}" y="${this.compactCards ? 23 : 29}" class="card-given-name">${escapeXml(
          dispGiven
        )}</text>
          <text x="${textX}" y="${this.compactCards ? 39 : 46}" class="card-surname">${escapeXml(
          dispSurname
        )}</text>
          <text x="${textX}" y="${this.compactCards ? 53 : 64}" class="card-years">${escapeXml(
          years
        )}</text>
          ${mrcaBadgeMarkup}
          ${cornerIconsMarkup}
        `;

        g.addEventListener("mouseenter", () => this._highlightPersonCrossLinks(n.id, true));
        g.addEventListener("mouseleave", () => this._highlightPersonCrossLinks(n.id, false));

        g.addEventListener("click", (e) => {
          const actionBtn = e.target.closest(".node-action-btn");
          if (actionBtn) {
            e.stopPropagation();
            const act = actionBtn.dataset.action;
            if (act === "focus" && this.callbacks.onFocusPerson) {
              this.callbacks.onFocusPerson(n.id);
              return;
            }
            if (act === "add-rel" && this.callbacks.onQuickAddRelative) {
              this.callbacks.onQuickAddRelative(n.id, "child");
              return;
            }
            if (act === "edit" && this.callbacks.onSelectPerson) {
              this.callbacks.onSelectPerson(n.id);
              return;
            }
          }
          if (this.panMoved) return;
          e.stopPropagation();
          if (this.callbacks.onSelectPerson) this.callbacks.onSelectPerson(n.id);
        });

        g.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          if (this.callbacks.onFocusPerson) this.callbacks.onFocusPerson(n.id);
        });

        this.nodesLayer.appendChild(g);
      }
    }

    _computeBounds(cardW, cardH) {
      if (this.nodePositions.size === 0) {
        this.bounds = { minX: -400, maxX: 400, minY: -300, maxY: 300 };
        return;
      }
      let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
      for (const pos of this.nodePositions.values()) {
        minX = Math.min(minX, pos.x - cardW / 2);
        maxX = Math.max(maxX, pos.x + cardW / 2);
        minY = Math.min(minY, pos.y - cardH / 2);
        maxY = Math.max(maxY, pos.y + cardH / 2);
      }
      this.bounds = { minX: minX - 80, maxX: maxX + 80, minY: minY - 80, maxY: maxY + 80 };
    }

    _updateMinimap() {
      if (!this.minimap) return;
      const canvas = this.minimap.querySelector("canvas");
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      const cw = canvas.width;
      const ch = canvas.height;
      ctx.clearRect(0, 0, cw, ch);

      const bw = Math.max(200, this.bounds.maxX - this.bounds.minX);
      const bh = Math.max(200, this.bounds.maxY - this.bounds.minY);
      const scale = Math.min((cw - 16) / bw, (ch - 16) / bh);
      const ox = (cw - bw * scale) / 2 - this.bounds.minX * scale;
      const oy = (ch - bh * scale) / 2 - this.bounds.minY * scale;

      for (const [id, pos] of this.nodePositions.entries()) {
        const mx = ox + pos.x * scale;
        const my = oy + pos.y * scale;
        if (this.kinshipHighlight && this.kinshipHighlight.personIds.has(id)) {
          ctx.fillStyle = "#f59e0b";
          ctx.fillRect(mx - 2.5, my - 2.5, 5, 5);
        } else if (id === this.focusPersonId) {
          ctx.fillStyle = "#38bdf8";
          ctx.fillRect(mx - 2.5, my - 2.5, 5, 5);
        } else {
          ctx.fillStyle = "rgba(148, 163, 184, 0.55)";
          ctx.fillRect(mx - 1.5, my - 1, 3, 2);
        }
      }

      const rect = this.container.getBoundingClientRect();
      if (rect.width && rect.height) {
        const vx1 = (-this.tx / this.scale) * scale + ox;
        const vy1 = (-this.ty / this.scale) * scale + oy;
        const vw = (rect.width / this.scale) * scale;
        const vh = (rect.height / this.scale) * scale;

        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(vx1, vy1, vw, vh);
      }
    }

    async exportFanChartPNG({ dpi = 600 } = {}) {
      if (this.mode !== "fan" || !this.svg || !this.nodesLayer) {
        throw new Error("Passa alla vista Ventaglio per esportare.");
      }

      const bbox = this.nodesLayer.getBBox();
      if (!bbox || !bbox.width || !bbox.height) {
        throw new Error("Ventaglio vuoto.");
      }

      // A4 @ 600 DPI = 7016 x 4961 px (297 x 210 mm)
      const scaleFactor = dpi / 600;
      const a4Long = Math.round(7016 * scaleFactor);
      const a4Short = Math.round(4961 * scaleFactor);
      const aspect = bbox.width / bbox.height;

      let targetW, targetH, marginPx;
      if (aspect >= 1.15) {
        // 180° / 220° fan -> A4 landscape
        targetW = a4Long;
        targetH = a4Short;
        marginPx = Math.round(180 * scaleFactor);
      } else {
        // 360° wheel -> full A4 short-edge square (210 x 210 mm @ 600 DPI)
        targetW = a4Short;
        targetH = a4Short;
        marginPx = Math.round(150 * scaleFactor);
      }

      const availW = targetW - marginPx * 2;
      const availH = targetH - marginPx * 2;
      const fitScale = Math.min(availW / bbox.width, availH / bbox.height);
      const vbW = targetW / fitScale;
      const vbH = targetH / fitScale;
      const vbX = bbox.x - (vbW - bbox.width) / 2;
      const vbY = bbox.y - (vbH - bbox.height) / 2;

      const rootStyle = getComputedStyle(document.documentElement);
      const isLightTheme = document.documentElement.getAttribute("data-theme") === "light";
      const bgCanvas = isLightTheme
        ? "#ffffff"
        : rootStyle.getPropertyValue("--bg-canvas").trim() || "#0b1120";
      const bgSurface = rootStyle.getPropertyValue("--bg-surface-solid").trim() || (isLightTheme ? "#ffffff" : "#111827");
      const accent = rootStyle.getPropertyValue("--accent").trim() || "#38bdf8";
      const textPrimary = rootStyle.getPropertyValue("--text-primary").trim() || (isLightTheme ? "#0f172a" : "#f8fafc");
      const textSecondary = rootStyle.getPropertyValue("--text-secondary").trim() || (isLightTheme ? "#475569" : "#94a3b8");
      const textMuted = rootStyle.getPropertyValue("--text-muted").trim() || "#64748b";

      const clone = this.svg.cloneNode(true);
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("width", String(targetW));
      clone.setAttribute("height", String(targetH));
      clone.setAttribute("viewBox", `${vbX.toFixed(2)} ${vbY.toFixed(2)} ${vbW.toFixed(2)} ${vbH.toFixed(2)}`);

      const clonedViewport = clone.querySelector(".tree-viewport");
      if (clonedViewport) {
        clonedViewport.removeAttribute("transform");
        clonedViewport.style.transition = "";
      }

      const styleEl = document.createElementNS("http://www.w3.org/2000/svg", "style");
      styleEl.textContent = `
        text { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
        .fan-text-name { fill: ${isLightTheme ? "#0f172a" : "#f8fafc"}; font-weight: 600; }
        .fan-text-years { fill: ${isLightTheme ? "rgba(15, 23, 42, 0.72)" : "rgba(248, 250, 252, 0.78)"}; font-weight: 500; }
        .fan-empty-plus { fill: ${textMuted}; font-size: 9.5px; font-weight: 600; opacity: 0.45; }
        .fan-center-circle { fill: ${bgSurface}; stroke: ${accent}; stroke-width: 3px; }
        .fan-center-given { fill: ${textPrimary}; font-weight: 700; }
        .fan-center-surname { fill: ${accent}; font-weight: 700; }
        .fan-center-years { fill: ${textSecondary}; }
      `;
      clone.insertBefore(styleEl, clone.firstChild);

      const svgStr = new XMLSerializer().serializeToString(clone);
      const svgBlob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
      const svgUrl = URL.createObjectURL(svgBlob);

      try {
        const img = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error("Errore nel rendering SVG per l'esportazione."));
          image.src = svgUrl;
        });

        const canvas = document.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = bgCanvas;
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const rawBlob = await new Promise((resolve, reject) => {
          canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Errore generazione PNG."))), "image/png");
        });

        // Embed PNG pHYs chunk so print software sees exact 600 DPI
        const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
        const pngWithDpi = injectPngDpi(rawBytes, dpi);
        const finalBlob = new Blob([pngWithDpi], { type: "image/png" });

        const fp = this.tree?.individuals?.[this.focusPersonId];
        const safeName = (fp?.fullName || "antenati")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-zA-Z0-9]+/g, "_")
          .replace(/^_|_$/g, "");
        const filename = `ventaglio_${safeName}_${this.fanGens}gen_${this.fanAngle}deg_${dpi}dpi.png`;

        const dlUrl = URL.createObjectURL(finalBlob);
        const a = document.createElement("a");
        a.href = dlUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);

        return { width: targetW, height: targetH, dpi, filename };
      } finally {
        URL.revokeObjectURL(svgUrl);
      }
    }
  }

  function injectPngDpi(pngBytes, dpi) {
    // Insert 21-byte pHYs chunk right after 8-byte PNG signature + 25-byte IHDR chunk
    if (pngBytes.length < 33) return pngBytes;
    const ppm = Math.round(dpi / 0.0254);
    const chunk = new Uint8Array(21);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, 9, false); // data length = 9
    chunk[4] = 0x70; // 'p'
    chunk[5] = 0x48; // 'H'
    chunk[6] = 0x59; // 'Y'
    chunk[7] = 0x73; // 's'
    view.setUint32(8, ppm, false);  // pixels per meter X
    view.setUint32(12, ppm, false); // pixels per meter Y
    chunk[16] = 1; // unit = meter

    let crc = 0xffffffff;
    for (let i = 4; i < 17; i++) {
      crc ^= chunk[i];
      for (let j = 0; j < 8; j++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
    }
    view.setUint32(17, (crc ^ 0xffffffff) >>> 0, false);

    const out = new Uint8Array(pngBytes.length + chunk.length);
    out.set(pngBytes.subarray(0, 33), 0);
    out.set(chunk, 33);
    out.set(pngBytes.subarray(33), 33 + chunk.length);
    return out;
  }

  return {
    Visualizer,
    getLifeYears,
    getInitials,
    getDefaultAvatarUrl,
    isPersonDeceased,
    escapeXml,
  };
})();
