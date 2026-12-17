/*
 * Keyboard and screen reader support for the hand-built user search
 * autocompletes (an <input> plus a container the page fills with suggestion
 * <button>s).
 *
 * The page keeps doing its own searching, rendering and picking. This script
 * only layers combobox semantics on top:
 *   - role="combobox" on the input, role="listbox" on the results container,
 *     role="option" on each suggestion, with aria-activedescendant tracking the
 *     highlighted one (DOM focus always stays on the input);
 *   - ArrowDown / ArrowUp (wrapping), Home / End, Enter to pick (calls the
 *     option's own click handler), Escape to close;
 *   - closes the list when focus leaves both the input and the list;
 *   - returns focus to the input after a pick;
 *   - announces the number of results through a visually hidden live region.
 *
 * Usage:
 *   <input data-autocomplete-results="#someResults"> is enhanced automatically.
 *   For rows added at runtime call
 *     window.ZanderA11y.enhanceAutocomplete(input, resultsEl, { close: fn })
 *   where close is optional. Without it, closing clears the container and, if
 *   the page shows and hides it through an inline display style, sets
 *   display:none (which is what every current template does).
 */
(function () {
  "use strict";

  var counter = 0;

  function nextId(prefix) {
    counter += 1;
    return prefix + "-" + counter;
  }

  function isHidden(el) {
    return el.hidden || el.style.display === "none" || el.classList.contains("d-none");
  }

  function defaultClose(resultsEl) {
    resultsEl.innerHTML = "";
    if (resultsEl.style.display) resultsEl.style.display = "none";
  }

  function enhanceAutocomplete(input, resultsEl, opts) {
    if (!input || !resultsEl) return;
    if (input.dataset.a11yAutocomplete === "1") return;
    input.dataset.a11yAutocomplete = "1";

    var options = opts || {};
    var close = typeof options.close === "function"
      ? options.close
      : function () { defaultClose(resultsEl); };

    if (!resultsEl.id) resultsEl.id = nextId("zac-list");
    var listId = resultsEl.id;
    var activeIndex = -1;
    var announceTimer = null;

    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", listId);
    resultsEl.setAttribute("role", "listbox");
    if (!resultsEl.hasAttribute("aria-label") && !resultsEl.hasAttribute("aria-labelledby")) {
      resultsEl.setAttribute("aria-label", "Suggestions");
    }

    // Visually hidden live region placed right after the results container.
    var live = document.createElement("span");
    live.setAttribute("aria-live", "polite");
    live.setAttribute("role", "status");
    live.style.cssText = "position:absolute;width:1px;height:1px;padding:0;margin:-1px;" +
      "overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0;";
    if (resultsEl.parentNode) resultsEl.parentNode.insertBefore(live, resultsEl.nextSibling);

    function getOptions() {
      return Array.prototype.slice.call(
        resultsEl.querySelectorAll(":scope > button, :scope > a, :scope > [role='option']")
      );
    }

    function isOpen() {
      return !isHidden(resultsEl) && getOptions().length > 0;
    }

    function setActive(index) {
      var opts = getOptions();
      opts.forEach(function (opt, i) {
        var on = i === index;
        opt.classList.toggle("active", on);
        opt.setAttribute("aria-selected", on ? "true" : "false");
      });
      activeIndex = index;
      if (index >= 0 && opts[index]) {
        input.setAttribute("aria-activedescendant", opts[index].id);
        if (typeof opts[index].scrollIntoView === "function") {
          opts[index].scrollIntoView({ block: "nearest" });
        }
      } else {
        input.removeAttribute("aria-activedescendant");
      }
    }

    function sync() {
      var opts = getOptions();
      opts.forEach(function (opt) {
        opt.setAttribute("role", "option");
        opt.setAttribute("tabindex", "-1");
        if (!opt.id) opt.id = nextId(listId + "-opt");
      });
      var open = isOpen();
      input.setAttribute("aria-expanded", open ? "true" : "false");
      if (!open || activeIndex >= opts.length) setActive(-1);

      clearTimeout(announceTimer);
      if (open) {
        var n = opts.length;
        announceTimer = setTimeout(function () {
          live.textContent = n + (n === 1 ? " result" : " results") + " available. Use the arrow keys to choose.";
        }, 400);
      } else {
        live.textContent = "";
      }
    }

    function closeList() {
      setActive(-1);
      close();
      sync();
    }

    var observer = new MutationObserver(function (records) {
      var rerendered = records.some(function (r) { return r.type === "childList"; });
      if (rerendered) activeIndex = -1;
      sync();
    });
    observer.observe(resultsEl, {
      childList: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"],
    });

    input.addEventListener("keydown", function (e) {
      if (!isOpen()) return;
      var opts = getOptions();
      var count = opts.length;
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          setActive(activeIndex < 0 ? 0 : (activeIndex + 1) % count);
          break;
        case "ArrowUp":
          e.preventDefault();
          setActive(activeIndex <= 0 ? count - 1 : activeIndex - 1);
          break;
        case "Home":
          if (activeIndex < 0) return;
          e.preventDefault();
          setActive(0);
          break;
        case "End":
          if (activeIndex < 0) return;
          e.preventDefault();
          setActive(count - 1);
          break;
        case "Enter":
          if (activeIndex < 0 || !opts[activeIndex]) return;
          e.preventDefault();
          opts[activeIndex].click();
          break;
        case "Escape":
          // Stop a surrounding Bootstrap modal closing as well.
          e.preventDefault();
          e.stopPropagation();
          closeList();
          break;
        default:
          break;
      }
    });

    // Keep DOM focus on the input when an option is pressed with the mouse,
    // so the focusout check below never closes the list mid-click.
    resultsEl.addEventListener("mousedown", function (e) {
      e.preventDefault();
    });

    // After a pick (mouse or Enter) the page's handler has run; bring focus
    // back to the input instead of leaving it on <body>.
    resultsEl.addEventListener("click", function () {
      if (input.isConnected && !input.disabled && document.activeElement !== input) {
        input.focus();
      }
    });

    function onFocusOut(e) {
      var to = e.relatedTarget;
      if (to && (to === input || resultsEl.contains(to))) return;
      if (isOpen()) closeList();
    }
    input.addEventListener("focusout", onFocusOut);
    resultsEl.addEventListener("focusout", onFocusOut);

    sync();
  }

  function enhanceAll(root) {
    var scope = root || document;
    var inputs = scope.querySelectorAll("input[data-autocomplete-results]");
    Array.prototype.forEach.call(inputs, function (input) {
      var resultsEl = null;
      try {
        resultsEl = document.querySelector(input.getAttribute("data-autocomplete-results"));
      } catch (err) {
        resultsEl = null;
      }
      if (resultsEl) enhanceAutocomplete(input, resultsEl);
    });
  }

  window.ZanderA11y = window.ZanderA11y || {};
  window.ZanderA11y.enhanceAutocomplete = enhanceAutocomplete;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { enhanceAll(); });
  } else {
    enhanceAll();
  }
})();
