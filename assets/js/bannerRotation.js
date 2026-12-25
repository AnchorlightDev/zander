/*
 * Rotates the slides rendered by views/partials/bannerSlides.ejs.
 * Each banner on the page runs independently. Slides after the first are only
 * downloaded when their turn comes, and one that fails to load is dropped.
 */
(function () {
  var INTERVAL_MS = 6000;
  var phone = window.matchMedia("(max-width: 767px)"); // as in style.css

  // Resolves once the slide can be shown.
  function load(slide) {
    var src = slide.getAttribute("data-src");
    if (!src) return Promise.resolve();
    if (phone.matches) src = slide.getAttribute("data-src-small") || src;

    return new Promise(function (resolve, reject) {
      if (slide.tagName === "VIDEO") {
        slide.addEventListener("loadeddata", resolve, { once: true });
        slide.addEventListener("error", reject, { once: true });
        slide.preload = "auto";
        slide.src = src;
      } else {
        var image = new Image();
        image.onload = function () {
          slide.style.backgroundImage = "url('" + src + "')";
          resolve();
        };
        image.onerror = reject;
        image.src = src;
      }
    }).then(function () {
      slide.removeAttribute("data-src");
    });
  }

  function rotate(container) {
    var slides = Array.prototype.slice.call(container.querySelectorAll(".hero-slide"));
    var current = 0;

    function scheduleNext() {
      if (slides.length > 1) setTimeout(advance, INTERVAL_MS);
    }

    function advance() {
      if (document.hidden) return scheduleNext();

      var nextIndex = (current + 1) % slides.length;
      var previous = slides[current];
      var next = slides[nextIndex];

      load(next).then(
        function () {
          if (next.tagName === "VIDEO") {
            var playing = next.play();
            if (playing) playing.catch(function () {});
          }
          next.classList.add("active");
          previous.classList.remove("active");
          if (previous.tagName === "VIDEO") previous.pause();
          current = nextIndex;
          scheduleNext();
        },
        function () {
          slides.splice(nextIndex, 1);
          current = slides.indexOf(previous);
          scheduleNext();
        }
      );
    }

    scheduleNext();
  }

  document.querySelectorAll(".hero-slides").forEach(rotate);
})();
