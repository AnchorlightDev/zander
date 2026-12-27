/** Address suggestions on the shipping form. Picking one is optional. */

/**
 * The house number the buyer typed, with any unit in front of it, such as
 * "Unit 3, 14" from "Unit 3, 14 Smith St". Empty when they typed none.
 */
function typedHouseNumber(typed, place) {
  var words = (typed || "").trim().split(/\s+/);
  var kept = [];
  // The last word is never a number on its own: something must follow it.
  for (var i = 0; i < words.length - 1; i++) {
    var word = words[i].replace(/,$/, "");
    var isUnitWord = /^(unit|apt|apartment|flat|lot|shop|suite|level|u|no\.?|#)$/i.test(word);
    var isNumber = /\d/.test(word) && !/^\d+(st|nd|rd|th)$/i.test(word);
    if (!isUnitWord && !isNumber) break;
    kept.push(words[i]);
  }
  while (kept.length && !/\d/.test(kept[kept.length - 1])) kept.pop();
  var number = kept.join(" ").replace(/,$/, "");
  // A search by postcode, or a street whose name starts with what was typed.
  var street = (place.street || place.name || "").toLowerCase() + " ";
  if (number === place.postcode || (number && street.indexOf(number.toLowerCase() + " ") === 0)) return "";
  return number;
}

/**
 * The street line for a suggestion. Suggestions often have no house number,
 * or the number of a shop on the same street, so what the buyer typed wins.
 */
function addressStreet(typed, place) {
  var street = place.street || place.name || "";
  var number = typedHouseNumber(typed, place) || place.housenumber || "";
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
    countryCode: document.getElementById("shipCountryCode"),
  };

  // The code only belongs to a country that came from a suggestion.
  if (fields.country && fields.countryCode) {
    fields.country.addEventListener("input", function () { fields.countryCode.value = ""; });
  }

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

      var shown = {};
      features.forEach(function (f) {
        var p = f.properties || {};
        var label = formatLabel(p, q);
        // Several places on one street read the same once the typed number is used.
        if (shown[label]) return;
        shown[label] = true;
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
    // Sent with the name, in case the server knows this country by another name.
    if (fields.countryCode && known.country) fields.countryCode.value = (p.countrycode || "").toUpperCase();

    hide();
    input.focus();
  }
})();
