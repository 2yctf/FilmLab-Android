/* FilmLab v2 · host_v2.jsx
 * 只服务 cep_v2.html 的独立入口；不碰 R8 的 jsx/host.jsx。
 */
#target photoshop

(function () {
  try { app.displayDialogs = DialogModes.NO; } catch (e) {}
})();

function FLV2_tmpFile(ext) {
  var stamp = new Date().getTime();
  return new File(Folder.temp.fsName + "/filmlab_v2_src_" + stamp + "." + ext);
}

function FLV2_getActiveDocumentData() {
  try {
    if (!app.documents.length) { return "ERR:no active document"; }
    var doc = app.activeDocument;
    var f = FLV2_tmpFile("png");
    var opts = new PNGSaveOptions();
    opts.compression = 6;
    var dup = doc.duplicate("flv2_tmp");
    dup.saveAs(f, opts, true, Extension.LOWERCASE);
    dup.close(SaveOptions.DONOTSAVECHANGES);
    try { app.activeDocument = doc; } catch (e) {}
    return "OK:" + f.fsName;
  } catch (e) {
    return "ERR:" + e.message;
  }
}

function FLV2_placeResult(path) {
  try {
    if (!app.documents.length) { return "ERR:no active document"; }
    var f = new File(path);
    if (!f.exists) { return "ERR:file missing"; }
    var targetName = app.activeDocument.name;
    var before = app.activeDocument.artLayers.length;
    var src = app.open(f);
    src.selection.selectAll();
    src.selection.copy();
    src.close(SaveOptions.DONOTSAVECHANGES);
    app.activeDocument = app.documents.getByName(targetName);
    app.activeDocument.paste();
    var layer = app.activeDocument.activeLayer;
    layer.name = "FilmLab v2 成品";
    return "OK:" + f.fsName + "|before=" + before + "|after=" + app.activeDocument.artLayers.length + "|layer=" + layer.name;
  } catch (e) {
    return "ERR:" + e.message;
  }
}
