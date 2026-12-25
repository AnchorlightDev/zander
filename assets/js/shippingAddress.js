/** Address suggestions on the shipping form. Picking one is optional. */

/**
 * The street line for a suggestion. Suggestions often have no house number,
 * or the number of a shop on the same street, so a number or unit the buyer
 * typed is always kept.
 */
function addressStreet(typed, place) {
  var street = place.street || place.name || "";
  var match = /^\s*((?:(?:unit|apt|flat|lot|shop|u)\s*)?\d+[a-z]?(?:\s*[\/-]\s*\d+[a-z]?)?)[\s,]+\S/i.exec(typed || "");
  var number = match ? match[1] : place.housenumber || "";
  return [number, street].filter(Boolean).join(" ");
}

/** The suburb or town. Australian and New Zealand addresses use the suburb, not the metro city. */
function addressTown(place) {
  var bySuburb = place.countrycode === "AU" || place.countrycode === "NZ";
  return (bySuburb ? place.district || place.suburb || place.city : place.suburb || place.city || place.district) || "";
}

(function () {
  var input = document.getElementById("shipAddress1");
  var list = document.getElementById("addressSuggestions");
  if (!input || !list) return;

  var fields = {
    city: document.getElementById("shipCity"),
    region: document.getElementById("shipRegion"),
    zip: document.getElementById("shipZip"),
    country: document.getElementById("shipCountry"),
  };

  var debounce = null;
  var controller = null;

  input.addEventListener("input", function () {
    var q = (input.value || "").trim();
    if (q.length < 3) { hide(); return; }
    clearTimeout(debounce);
    debounce = setTimeout(function () { search(q); }, 350);
  });

  document.addEventListener("click", function (e) {
    if (!input.contains(e.target) && !list.contains(e.target)) hide();
  });

  function hide() {
    list.style.display = "none";
    list.innerHTML = "";
  }

  function search(q) {
    if (controller) controller.abort();
    controller = new AbortController();

    var url = "https://photon.komoot.io/api/"
      + "?q=" + encodeURIComponent(q)
      + "&limit=5&lang=en";

    fetch(url, { signal: controller.signal })
    .then(function (r) { return r.json(); })
    .then(function (data) {
      list.innerHTML = "";
      var features = (data && data.features) || [];
      if (!features.length) { hide(); return; }

      features.forEach(function (f) {
        var p = f.properties || {};
        var label = formatLabel(p, q);
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "list-group-item list-group-item-action py-2 small";
        btn.textContent = label;
        btn.addEventListener("click", function () { pick(p); });
        list.appendChild(btn);
      });
      list.style.display = "block";
    })
    .catch(function (err) {
      if (err.name !== "AbortError") hide();
    });
  }

  function formatLabel(p, typed) {
    var parts = [];
    var street = addressStreet(typed, p);
    if (street) parts.push(street);
    if (addressTown(p)) parts.push(addressTown(p));
    if (p.state) parts.push(p.state);
    if (p.postcode) parts.push(p.postcode);
    if (p.country) parts.push(p.country);
    return parts.join(", ") || p.name || "";
  }

  function pick(p) {
    input.value = addressStreet(input.value, p) || input.value;

    // Only fill what the suggestion knows, so nothing already typed is wiped.
    var known = {
      city: addressTown(p),
      region: p.state,
      zip: p.postcode,
      country: p.country || (p.countrycode || "").toUpperCase(),
    };
    Object.keys(known).forEach(function (key) {
      if (fields[key] && known[key]) fields[key].value = known[key];
    });

    hide();
    input.focus();
  }
})();
