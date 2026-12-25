/*
 * Image uploads for the event, event template and default announcement editors.
 *
 * Choosing a file uploads it straight away and fills in the matching URL box.
 * The save button is off while an upload is running, so an event cannot be
 * saved without the image that was just picked.
 */
(function () {
  var SAVE_BUTTONS = '#saveBtn, #templateForm button[type="submit"]';
  var uploadsRunning = 0;
  var pausedButtons = [];

  function uploadStarted() {
    uploadsRunning++;
    if (uploadsRunning > 1) return;
    pausedButtons = Array.prototype.filter.call(document.querySelectorAll(SAVE_BUTTONS), function (button) {
      return !button.disabled;
    });
    pausedButtons.forEach(function (button) { button.disabled = true; });
  }

  function uploadFinished() {
    uploadsRunning--;
    if (uploadsRunning) return;
    pausedButtons.forEach(function (button) { button.disabled = false; });
    pausedButtons = [];
  }

  /** Upload one image and return its hosted URL. Throws with a readable message. */
  async function uploadEventImage(file, folder) {
    var body = new FormData();
    // `folder` must come before the file: the server only sees fields sent ahead of it.
    body.append("folder", folder);
    body.append("file", file);

    uploadStarted();
    try {
      var json;
      try {
        var res = await fetch("/api/upload/image", { method: "POST", body: body });
        json = await res.json();
      } catch (_) {
        throw new Error("Upload failed. Please try again.");
      }
      if (!json.success) throw new Error(json.message || "Upload failed");
      return json.data.url;
    } finally {
      uploadFinished();
    }
  }

  function showStatus(el, text, tone) {
    if (!el) return;
    el.classList.remove("d-none", "text-info", "text-success", "text-danger");
    el.classList.add("text-" + tone);
    el.textContent = text;
  }

  // Uploads the file chosen in `input`, reporting progress in `status`.
  // A failure stays on screen: the form would otherwise look fine and save
  // without the image.
  async function uploadChosenFile(input, status, folder, onUploaded) {
    var file = input.files[0];
    if (!file) return true;
    input.disabled = true;
    showStatus(status, "Uploading…", "info");
    try {
      onUploaded(await uploadEventImage(file, folder));
      input.value = "";
      showStatus(status, "Uploaded!", "success");
      return true;
    } catch (error) {
      showStatus(status, error.message, "danger");
      return false;
    } finally {
      input.disabled = false;
    }
  }

  /** Wire up a banner or logo field: file picker, URL box, preview and clear button. */
  function setupImageUpload(hiddenId, fileId, retryBtnId, manualId, previewId, statusId, clearBtnId, folder) {
    var hidden = document.getElementById(hiddenId);
    var fileInput = document.getElementById(fileId);
    var retryBtn = document.getElementById(retryBtnId);
    var manual = document.getElementById(manualId);
    var preview = document.getElementById(previewId);
    var status = document.getElementById(statusId);
    var clearBtn = document.getElementById(clearBtnId);
    if (!hidden || !fileInput || !retryBtn || !manual || !preview) return;

    function setUrl(url) {
      hidden.value = url;
      manual.value = url;
      if (url) preview.querySelector("img").src = url;
      preview.classList.toggle("d-none", !url);
    }

    async function upload() {
      retryBtn.classList.add("d-none");
      var ok = await uploadChosenFile(fileInput, status, folder, setUrl);
      retryBtn.classList.toggle("d-none", ok);
    }

    fileInput.addEventListener("change", upload);
    retryBtn.addEventListener("click", upload);
    manual.addEventListener("change", function () { setUrl(manual.value.trim()); });
    if (clearBtn) {
      clearBtn.addEventListener("click", function (e) {
        e.preventDefault();
        setUrl("");
        fileInput.value = "";
        retryBtn.classList.add("d-none");
        if (status) status.classList.add("d-none");
      });
    }
  }

  // Popup image fields (views/partials/events/popup-image-field.ejs) sit in
  // announcement rows that are added and removed, so listen on the document.
  document.addEventListener("change", function (e) {
    if (!e.target.classList || !e.target.classList.contains("ann-popupImageFile")) return;
    var field = e.target.closest(".ann-popup-image");
    uploadChosenFile(e.target, field.querySelector(".ann-popupImageStatus"), "zander/events/popups", function (url) {
      field.querySelector(".ann-popupImageUrl").value = url;
    });
  });

  window.uploadEventImage = uploadEventImage;
  window.setupImageUpload = setupImageUpload;
})();
