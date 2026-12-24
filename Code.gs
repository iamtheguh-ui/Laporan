/**
 * Dashboard Engine - Backend
 */

function doGet(e) {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('Dashboard Engine')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Helper cepat mencari sheet berdasarkan GID
 */
function getSheetByGid(ss, gidStr) {
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getSheetId().toString() === String(gidStr)) {
      return sheets[i];
    }
  }
  throw new Error("GID " + gidStr + " tidak ditemukan di dalam file Google Sheet ini.");
}

/**
 * Helper mencari baris kosong pertama berdasarkan kolom acuan dan baris awal data
 */
function getNextRowInCol(sheet, colIndex, startRow) {
  var lastRow = sheet.getLastRow();
  if (lastRow < startRow) return startRow;
  var colValues = sheet.getRange(1, colIndex, lastRow, 1).getValues();
  for (var r = colValues.length - 1; r >= startRow - 1; r--) {
    if (colValues[r][0] !== "" && colValues[r][0] !== null && colValues[r][0] !== undefined) {
      return r + 2;
    }
  }
  return startRow;
}

/* ==========================================================================
   CACHE & PERCEPATAN BACA LAPORAN
   --------------------------------------------------------------------------
   - CacheService chunked (aman untuk payload > 100 KB) + gzip bila tersedia,
     supaya pembukaan menu Laporan berulang tidak membaca ulang seluruh sheet.
   - Generasi cache disimpan di ScriptProperties; saat ada perubahan data
     cukup naikkan generasi grup terkait sehingga cache lama otomatis
     diabaikan dan kedaluwarsa dengan sendirinya (TTL).
   - Spreadsheet & sheet juga di-cache per eksekusi agar openById()/getSheets()
     tidak dipanggil berulang kali dalam satu permintaan.
   ========================================================================== */
var LAPORAN_CACHE_TTL_SECONDS = 60;
var LAPORAN_RAYON_CACHE_TTL_SECONDS = 900;
var LAPORAN_CACHE_CHUNK_SIZE = 90000;
var LAPORAN_CACHE_CHUNK_SIZE_RAW = 20000;
var _LAPORAN_SS_CACHE_ = {};
var _LAPORAN_SHEET_CACHE_ = {};
var _LAPORAN_CACHE_GEN_ = {};
var _LAPORAN_MEM_CACHE_ = {};

function laporanOpenSpreadsheet_(ssId) {
  var key = String(ssId || "");
  if (_LAPORAN_SS_CACHE_[key]) return _LAPORAN_SS_CACHE_[key];
  var ss = SpreadsheetApp.openById(ssId);
  _LAPORAN_SS_CACHE_[key] = ss;
  return ss;
}

function laporanGetSheetByGid_(ssId, gid) {
  var key = String(ssId || "") + "|gid|" + String(gid || "");
  if (_LAPORAN_SHEET_CACHE_[key]) return _LAPORAN_SHEET_CACHE_[key];
  var ss = laporanOpenSpreadsheet_(ssId);
  var sheet = getSheetByGid(ss, gid);
  _LAPORAN_SHEET_CACHE_[key] = sheet;
  return sheet;
}

function laporanCacheGen_(group) {
  var g = String(group || "laporan");
  if (_LAPORAN_CACHE_GEN_[g] !== undefined) return _LAPORAN_CACHE_GEN_[g];
  var val = "0";
  try {
    var props = PropertiesService.getScriptProperties();
    var raw = props.getProperty("LPR_CACHE_GEN_" + g);
    if (raw !== null && raw !== undefined && String(raw) !== "") val = String(raw);
  } catch (e) {}
  _LAPORAN_CACHE_GEN_[g] = val;
  return val;
}

function laporanCacheKey_(group, suffix) {
  var g = String(group || "laporan").replace(/[^A-Za-z0-9_]/g, "_");
  var s = String(suffix === undefined || suffix === null ? "" : suffix).replace(/[^A-Za-z0-9_]/g, "_");
  return "LPR_" + g + "_" + laporanCacheGen_(group) + "_" + s;
}

function laporanCacheBump_(group) {
  var g = String(group || "laporan");
  var next = String(Date.now()) + "_" + String(Math.floor(Math.random() * 100000));
  try {
    var props = PropertiesService.getScriptProperties();
    props.setProperty("LPR_CACHE_GEN_" + g, next);
  } catch (e) {}
  _LAPORAN_CACHE_GEN_[g] = next;
}

function laporanInvalidateDataCaches_(groups) {
  var list = groups && groups.length ? groups : ["laporan", "loyalti", "analisa"];
  for (var i = 0; i < list.length; i++) laporanCacheBump_(list[i]);
}

function laporanCacheGet_(key) {
  var now = Date.now();
  var mem = _LAPORAN_MEM_CACHE_[key];
  if (mem) {
    if (mem.exp > now) return mem.value;
    delete _LAPORAN_MEM_CACHE_[key];
  }
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  if (!cache) return null;
  try {
    var metaRaw = cache.get(key + "_M");
    if (!metaRaw) return null;
    var meta = JSON.parse(metaRaw);
    if (!meta || !meta.c) return null;
    var parts = [];
    if (typeof cache.getAll === "function") {
      var keys = [];
      for (var k = 0; k < meta.c; k++) keys.push(key + "_" + k);
      var vals = cache.getAll(keys) || {};
      for (var i = 0; i < keys.length; i++) {
        var chunk = vals[keys[i]];
        if (chunk === null || chunk === undefined) return null;
        parts.push(chunk);
      }
    } else {
      for (var j = 0; j < meta.c; j++) {
        var part = cache.get(key + "_" + j);
        if (part === null || part === undefined) return null;
        parts.push(part);
      }
    }
    var payload = parts.join("");
    if (meta.z) {
      if (typeof Utilities === "undefined" || !Utilities.ungzip || !Utilities.base64Decode || !Utilities.newBlob) return null;
      payload = Utilities.ungzip(Utilities.newBlob(Utilities.base64Decode(payload))).getDataAsString();
    }
    return JSON.parse(payload);
  } catch (err) {
    return null;
  }
}

function laporanCachePut_(key, value, ttlSeconds) {
  var ttl = Number(ttlSeconds) || LAPORAN_CACHE_TTL_SECONDS;
  try {
    _LAPORAN_MEM_CACHE_[key] = { value: value, exp: Date.now() + ttl * 1000 };
  } catch (memErr) {}
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (e) { cache = null; }
  if (!cache) return;
  try {
    var json = JSON.stringify(value);
    if (json === undefined || json === null) return;
    var encoded = json;
    var compressed = false;
    if (typeof Utilities !== "undefined" && Utilities.gzip && Utilities.base64Encode && Utilities.newBlob) {
      try {
        var gz = Utilities.gzip(Utilities.newBlob(json, "application/json", "cache.json"));
        encoded = Utilities.base64Encode(gz.getBytes());
        compressed = true;
      } catch (gzErr) {
        encoded = json;
        compressed = false;
      }
    }
    var chunkSize = compressed ? LAPORAN_CACHE_CHUNK_SIZE : LAPORAN_CACHE_CHUNK_SIZE_RAW;
    var chunks = [];
    for (var p = 0; p < encoded.length; p += chunkSize) {
      chunks.push(encoded.substring(p, p + chunkSize));
    }
    if (!chunks.length) chunks.push("");
    // Simpan chunk dulu, meta terakhir agar tidak ada pembacaan parsial.
    for (var c = 0; c < chunks.length; c++) {
      cache.put(key + "_" + c, chunks[c], ttl);
    }
    cache.put(key + "_M", JSON.stringify({ c: chunks.length, z: compressed ? 1 : 0 }), ttl);
  } catch (putErr) {
    try { cache.remove(key + "_M"); } catch (rErr) {}
  }
}

/**
 * Helper verifikasi hak akses Admin/Supervisor
 */
function isAdminOrSupervisor(divisi) {
  if (!divisi) return false;
  var d = String(divisi).toLowerCase().trim();
  return d.indexOf("admin") !== -1 || d.indexOf("spv") !== -1 || d.indexOf("supervisor") !== -1 || d.indexOf("ho") !== -1 || d.indexOf("all") !== -1;
}

/**
 * Helper Sanitizer Nama File (Tanpa Regex agar 100% aman di Rhino)
 */
function sanitizeFilename(str) {
  var s = String(str || "TOKO");
  var out = "";
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_' || c === '-') {
      out += c;
    } else {
      out += '_';
    }
  }
  return out;
}

/**
 * Helper Upload Foto Base64 ke Google Drive & Mengembalikan URL dengan Fallback Aman
 */
function uploadImageToDrive(base64Data, filename) {
  return uploadImageToDriveCustomFolder(base64Data, filename, null);
}

function uploadImageToDriveCustomFolder(base64Data, filename, folderId) {
  if (!base64Data || base64Data.indexOf('data:image') === -1) {
    return base64Data || "";
  }
  try {
    var splitData = base64Data.split(',');
    var contentType = splitData[0].split(';')[0].split(':')[1];
    var bytes = Utilities.base64Decode(splitData[1]);
    var blob = Utilities.newBlob(bytes, contentType, filename);

    var file = null;
    if (folderId) {
      try {
        var folder = DriveApp.getFolderById(folderId);
        file = folder.createFile(blob);
      } catch (fErr) {
        file = DriveApp.createFile(blob);
      }
    } else {
      file = DriveApp.createFile(blob);
    }

    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    return file.getUrl();
  } catch (err) {
    Logger.log("Error upload foto: " + err.message);
    return "Error Upload: " + err.message;
  }
}

/**
 * Fetcher tanggal update dengan sistem cache (15 Menit)
 */
function fetchUpdateDate() {
  try {
    var cache = CacheService.getScriptCache();
    var cached = cache.get("SCORECARD_UPDATE_DATE");
    if (cached) return cached;

    var ss = SpreadsheetApp.openById("1N0AB8WHFEOSVlwlaRpwljucGOrBXDGSxnjLjS1s6xgI");
    var sheet = getSheetByGid(ss, "1339176422");
    var val = sheet.getRange("C2").getValue();
    var result = "";
    if (val instanceof Date) {
      result = Utilities.formatDate(val, "GMT+7", "EEEE, dd MMMM yyyy");
    } else {
      result = val ? String(val) : "";
    }
    if (result) cache.put("SCORECARD_UPDATE_DATE", result, 900);
    return result;
  } catch (e) {
    return "";
  }
}

/**
 * Fetcher Master Item List dari Spreadsheet 19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0 GID 1476707678
 * Kolom A = Kode Item, Kolom B = Nama Barang / Item
 */
function getMasterItemData() {
  try {
    var cache = CacheService.getScriptCache();
    var cached = cache.get("MASTER_ITEM_LIST_V1");
    if (cached) {
      try { return JSON.parse(cached); } catch(e) {}
    }

    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "1476707678");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 2) {
      return { success: true, items: [] };
    }

    var items = [];
    for (var r = 1; r < data.length; r++) {
      var kd = data[r][0] !== undefined && data[r][0] !== null ? String(data[r][0]).trim() : "";
      var nm = data[r][1] !== undefined && data[r][1] !== null ? String(data[r][1]).trim() : "";
      if (kd !== "" || nm !== "") {
        items.push({
          kode: kd,
          nama: nm,
          label: kd + (nm ? (" - " + nm) : "")
        });
      }
    }

    var resultObj = { success: true, items: items };
    try {
      var jsonStr = JSON.stringify(resultObj);
      if (jsonStr.length < 95000) {
        cache.put("MASTER_ITEM_LIST_V1", jsonStr, 1800); // Cache 30 Menit
      }
    } catch(err) {}

    return resultObj;
  } catch (err) {
    return { success: false, message: err.message, items: [] };
  }
}

/**
 * Verifikasi Login User & Presensi Otomatis
 */
function verifyLogin(userKey, password) {
  try {
    var ss = SpreadsheetApp.openById("1WuZDbU_gUS-PhS-H_A1iIXEeFqEnQYeT56DiinZQa8Q");
    var sheet = getSheetByGid(ss, "806111467");
    var data = sheet.getDataRange().getValues();

    if (data.length < 2) {
      return { success: false, message: "Data pengguna kosong di server." };
    }

    var inputKey = userKey ? String(userKey).trim().toLowerCase() : "";
    var inputPass = password ? String(password).trim() : "";

    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      var depo = row[0] ? String(row[0]).trim() : "";
      var kdSls = row[1] ? String(row[1]).trim() : "";
      var namaSls = row[2] ? String(row[2]).trim() : "";
      var passVal = row[3] ? String(row[3]).trim() : "";
      var divisi = row[4] ? String(row[4]).trim() : "";

      var matchUser = (kdSls.toLowerCase() === inputKey || namaSls.toLowerCase() === inputKey);
      var matchPass = (passVal === inputPass);

      if (matchUser && matchPass) {
        recordLoginAttendance(sheet, r + 1);

        return {
          success: true,
          user: {
            depo: depo,
            kdSls: kdSls,
            namaSls: namaSls,
            divisi: divisi
          }
        };
      }
    }

    return { success: false, message: "Kode/Nama Salesman atau Password salah!" };

  } catch (err) {
    return { success: false, message: "Terjadi kesalahan: " + err.message };
  }
}

function recordLoginAttendance(sheet, rowIndex) {
  try {
    var now = new Date();
    var day = now.getDate();
    var currentMonthYear = Utilities.formatDate(now, "GMT+7", "yyyy-MM");

    var scriptProps = PropertiesService.getScriptProperties();
    var lastMonth = scriptProps.getProperty('LAST_LOGIN_MONTH');

    if (lastMonth !== currentMonthYear) {
      var lastRow = sheet.getLastRow();
      if (lastRow >= 2) {
        sheet.getRange(2, 7, lastRow - 1, 31).clearContent();
      }
      scriptProps.setProperty('LAST_LOGIN_MONTH', currentMonthYear);
    }

    var colIndex = 6 + day;
    var timeStr = Utilities.formatDate(now, "GMT+7", "HH:mm:ss");
    sheet.getRange(rowIndex, colIndex).setValue(timeStr);
  } catch (e) {
    Logger.log("Error recordLoginAttendance: " + e.toString());
  }
}

function getOmsetRealtimeData() {
  try {
    var ss = SpreadsheetApp.openById("1ssi1n1H2UhSGsQsBG-dV1lcaWchBSKL9FLNrkpluDOM");
    var sheet = getSheetByGid(ss, "1648257239");
    var data = sheet.getDataRange().getValues();

    if (data.length < 1) {
      return { success: true, headers: [], rows: [], lastUpdate: fetchUpdateDate() };
    }

    var rawHeaders = data[0] || [];
    var rawRows = data.slice(1);

    var headers = rawHeaders.slice(1).map(function(h, idx) {
      return (h !== "" && h !== null && h !== undefined) ? String(h).trim() : ("Kolom " + (idx + 2));
    });

    var rows = [];
    rawRows.forEach(function(row, rIdx) {
      var sliceCells = row.slice(1);
      var hasData = sliceCells.some(function(cell) {
        return cell !== "" && cell !== null && cell !== undefined;
      });

      if (hasData) {
        rows.push({
          sheetRow: rIdx + 2,
          cells: sliceCells
        });
      }
    });

    return {
      success: true,
      headers: headers,
      rows: rows,
      lastUpdate: fetchUpdateDate()
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function getMonitoringData() {
  try {
    var ss = SpreadsheetApp.openById("1gC5XIbtA5SCrxKTYoEPuYL0Y-RzY5GYjqoyNxJjg64Q");
    var sheet = getSheetByGid(ss, "0");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 2) {
      return { success: true, headers: [], rows: [], lastUpdate: fetchUpdateDate() };
    }

    var headers = data[1] || [];
    var rows = data.slice(2).filter(function(row) {
      return row.some(function(cell) {
        return cell !== "" && cell !== null && cell !== undefined;
      });
    });

    return {
      success: true,
      headers: headers,
      rows: rows,
      lastUpdate: fetchUpdateDate()
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function getMonitoringEceranData() {
  try {
    var ss = SpreadsheetApp.openById("1gC5XIbtA5SCrxKTYoEPuYL0Y-RzY5GYjqoyNxJjg64Q");
    var sheet = getSheetByGid(ss, "1538649350");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 2) {
      return { success: true, headers: [], rows: [], lastUpdate: fetchUpdateDate() };
    }

    var headers = data[1] || [];
    var rows = data.slice(2).filter(function(row) {
      return row.some(function(cell) {
        return cell !== "" && cell !== null && cell !== undefined;
      });
    });

    return {
      success: true,
      headers: headers,
      rows: rows,
      lastUpdate: fetchUpdateDate()
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function getHeroesSubTabData(gid, headerRowIndex, ssId) {
  try {
    var idx = headerRowIndex !== undefined && headerRowIndex !== null ? Number(headerRowIndex) : 3;
    var targetSsId = ssId || "1aW0Ccr9jujcDtRqgldRrqdtmeN4gw1bM6VVUubyOzsM";

    var ss = SpreadsheetApp.openById(targetSsId);
    var sheet = getSheetByGid(ss, gid);
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length <= idx) {
      return { success: true, criteria: [], headers: [], rows: [], lastUpdate: fetchUpdateDate() };
    }

    var selectedHeaderRow = data[idx] || [];
    var isBadHeader = selectedHeaderRow.some(function(cell) {
      return String(cell).toUpperCase().indexOf("UPDATE") !== -1;
    });

    if (isBadHeader) {
      var bestIdx = idx;
      var maxHeaderCount = 0;
      for (var checkRow = 0; checkRow < Math.min(data.length, 6); checkRow++) {
        var rowText = data[checkRow] || [];
        var countTitles = 0;
        rowText.forEach(function(c) {
          var str = String(c).trim();
          if (str !== "" && str.toUpperCase().indexOf("UPDATE") === -1 && isNaN(Number(str))) {
            countTitles++;
          }
        });
        if (countTitles > maxHeaderCount) {
          maxHeaderCount = countTitles;
          bestIdx = checkRow;
        }
      }
      idx = bestIdx;
    }

    var rawCriteria = (idx >= 1 && data[idx - 1]) ? data[idx - 1] : [];
    var rawHeaders = data[idx] || [];
    var rawRows = data.slice(idx + 1);

    var maxCols = 0;
    for (var r = 0; r < data.length; r++) {
      if (data[r].length > maxCols) maxCols = data[r].length;
    }

    var validIndices = [];
    var headers = [];
    var criteria = [];
    for (var c = 0; c < maxCols; c++) {
      var h = rawHeaders[c];
      var headerStr = (h !== "" && h !== null && h !== undefined) ? String(h).trim() : ("Kolom " + (c + 1));
      validIndices.push(c);
      headers.push(headerStr);
      criteria.push(rawCriteria[c] !== undefined ? String(rawCriteria[c]).trim() : "");
    }

    var rows = [];
    rawRows.forEach(function(row, rIdx) {
      var sheetRowNumber = rIdx + idx + 2;
      var filteredCells = validIndices.map(function(cIdx) {
        return row[cIdx] !== undefined ? row[cIdx] : "";
      });

      var hasData = filteredCells.some(function(cell) {
        return cell !== "" && cell !== null && cell !== undefined;
      });

      if (hasData) {
        rows.push({
          sheetRow: sheetRowNumber,
          cells: filteredCells,
          origCols: validIndices
        });
      }
    });

    return {
      success: true,
      criteria: criteria,
      headers: headers,
      rows: rows,
      lastUpdate: fetchUpdateDate()
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function getHeroesNabatiData() {
  return getHeroesSubTabData("248207488", 3);
}

function scorecardTrim_(value) {
  return value === undefined || value === null ? "" : String(value).trim();
}

function scorecardBuildGroups_(rowValues, startIndex, separatorMap) {
  var groups = [];
  if (!rowValues) return groups;
  var n = rowValues.length;
  for (var c = Math.max(0, startIndex || 0); c < n; c++) {
    if (separatorMap[c]) continue;
    var text = scorecardTrim_(rowValues[c]);
    if (!text) continue;
    var span = 1;
    var next = c + 1;
    while (next < n && !separatorMap[next] && !scorecardTrim_(rowValues[next])) {
      span++;
      next++;
    }
    groups.push({ start: c, span: span, text: text });
    c = next - 1;
  }
  return groups;
}

function scorecardAddUngroupedCells_(groups, rowValues, startIndex, separatorMap) {
  var covered = {};
  for (var g = 0; g < groups.length; g++) {
    for (var k = groups[g].start; k < groups[g].start + groups[g].span; k++) {
      covered[k] = true;
    }
  }
  var n = rowValues ? rowValues.length : 0;
  for (var c = Math.max(0, startIndex || 0); c < n; c++) {
    if (separatorMap[c] || covered[c]) continue;
    var text = scorecardTrim_(rowValues[c]);
    if (!text) continue;
    groups.push({ start: c, span: 1, text: text });
  }
  groups.sort(function(a, b) { return a.start - b.start; });
  return groups;
}

function getScorecardData() {
  try {
    var ss = SpreadsheetApp.openById("1N0AB8WHFEOSVlwlaRpwljucGOrBXDGSxnjLjS1s6xgI");
    var sheet = getSheetByGid(ss, "1339176422");
    // getDisplayValues dipakai agar angka & persentase sama persis dengan
    // format yang tampil di sheet (mis. "1,615,207,094", "41.5%").
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 4) {
      return {
        success: true,
        structureVersion: 2,
        title: "",
        infoLabel: "UPDATE DBASE",
        updateDate: fetchUpdateDate(),
        criteria: [],
        headers: [],
        topRow: [],
        topGroups: [],
        criteriaGroups: [],
        separatorCols: [],
        firstMetricCol: 0,
        rows: [],
        lastUpdate: fetchUpdateDate()
      };
    }

    var rawTopRow = data[1] || [];
    var rawCriteria = data[2] || [];
    var rawHeaders = data[3] || [];
    var rawDataRows = [];
    for (var r = 4; r < data.length; r++) {
      var row = data[r] || [];
      var trimmedRow = [];
      var hasContent = false;
      for (var c = 0; c < row.length; c++) {
        var cell = scorecardTrim_(row[c]);
        trimmedRow.push(cell);
        if (cell !== "") hasContent = true;
      }
      if (hasContent) rawDataRows.push(trimmedRow);
    }

    var lastCol = -1;
    function scanLastCol(arr) {
      if (!arr) return;
      for (var i = 0; i < arr.length; i++) {
        if (scorecardTrim_(arr[i]) !== "" && i > lastCol) lastCol = i;
      }
    }
    scanLastCol(rawTopRow);
    scanLastCol(rawCriteria);
    scanLastCol(rawHeaders);
    for (var d = 0; d < rawDataRows.length; d++) scanLastCol(rawDataRows[d]);

    var width = lastCol + 1;
    if (width < 1) width = rawHeaders.length;

    var topRow = [];
    var criteria = [];
    var headers = [];
    for (var col = 0; col < width; col++) {
      topRow.push(scorecardTrim_(rawTopRow[col]));
      criteria.push(scorecardTrim_(rawCriteria[col]));
      headers.push(scorecardTrim_(rawHeaders[col]));
    }

    var rows = [];
    for (var dr = 0; dr < rawDataRows.length; dr++) {
      var src = rawDataRows[dr];
      var out = [];
      for (var dc = 0; dc < width; dc++) out.push(scorecardTrim_(src[dc]));
      rows.push(out);
    }

    // Kolom pemisah: header & kriteria kosong dan seluruh baris data kosong.
    var separatorCols = [];
    var separatorMap = {};
    for (var sc = 0; sc < width; sc++) {
      if (headers[sc] !== "" || criteria[sc] !== "") continue;
      var allEmpty = true;
      for (var rr = 0; rr < rows.length; rr++) {
        if (rows[rr][sc] !== "") { allEmpty = false; break; }
      }
      if (allEmpty) {
        separatorCols.push(sc);
        separatorMap[sc] = true;
      }
    }

    // Kolom metrik pertama (TARGET/REAL/ROA/TGT/%) setelah kolom identitas.
    var firstMetricCol = width;
    for (var fc = 0; fc < width; fc++) {
      if (/^(TARGET|REAL|ROA|TGT|%)$/i.test(headers[fc])) {
        firstMetricCol = fc;
        break;
      }
    }
    if (firstMetricCol === width) firstMetricCol = 0;

    // Ambil grup header langsung dari merged cell sheet (baris 2 = grup atas,
    // baris 3 = kriteria). Bila tidak tersedia, susun otomatis dari isi baris.
    var topGroups = [];
    var criteriaGroups = [];
    try {
      var headerRange = sheet.getRange(1, 1, Math.min(4, sheet.getMaxRows()), width);
      var mergedRanges = headerRange.getMergedRanges();
      for (var m = 0; m < mergedRanges.length; m++) {
        var mr = mergedRanges[m];
        if (mr.getNumRows() !== 1) continue;
        var mrRow = mr.getRow();
        var start = mr.getColumn() - 1;
        var span = mr.getNumColumns();
        if (start < 0 || start >= width) continue;
        if (mrRow === 2 && start >= firstMetricCol) {
          var topText = scorecardTrim_(mr.getDisplayValue()) || topRow[start];
          if (topText) topGroups.push({ start: start, span: span, text: topText });
        } else if (mrRow === 3) {
          var critText = scorecardTrim_(mr.getDisplayValue()) || criteria[start];
          if (critText) criteriaGroups.push({ start: start, span: span, text: critText });
        }
      }
    } catch (mergeErr) {}

    if (!topGroups.length) topGroups = scorecardBuildGroups_(topRow, firstMetricCol, separatorMap);
    if (!criteriaGroups.length) criteriaGroups = scorecardBuildGroups_(criteria, 0, separatorMap);
    topGroups = scorecardAddUngroupedCells_(topGroups, topRow, firstMetricCol, separatorMap);
    criteriaGroups = scorecardAddUngroupedCells_(criteriaGroups, criteria, 0, separatorMap);

    var updateDate = scorecardTrim_(rawTopRow[2]) || fetchUpdateDate();

    return {
      success: true,
      structureVersion: 2,
      title: scorecardTrim_(data[0] && data[0][0]),
      infoLabel: scorecardTrim_(rawTopRow[0]) || "UPDATE DBASE",
      updateDate: updateDate,
      lastUpdate: updateDate,
      criteria: criteria,
      headers: headers,
      topRow: topRow,
      topGroups: topGroups,
      criteriaGroups: criteriaGroups,
      separatorCols: separatorCols,
      firstMetricCol: firstMetricCol,
      rows: rows
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function getKompetisiData() {
  try {
    var ss = SpreadsheetApp.openById("1O4gIP5d78NmVDWzQ_aGOCoadBx79vgPjsX1uZUR4Tp8");
    var meijiSheet = getSheetByGid(ss, "2127133764");
    var meijiData = meijiSheet.getDataRange().getValues();
    var meijiHeaders = meijiData.length >= 3 ? meijiData[2] : [];
    var meijiRows = meijiData.length > 3 ? meijiData.slice(3).filter(function(row) {
      return row.some(function(cell) { return cell !== "" && cell !== null && cell !== undefined; });
    }) : [];

    var simbaSheet = getSheetByGid(ss, "271515604");
    var simbaData = simbaSheet.getDataRange().getValues();
    var simbaHeaders = simbaData.length >= 3 ? simbaData[2] : [];
    var simbaRows = simbaData.length > 3 ? simbaData.slice(3).filter(function(row) {
      return row.some(function(cell) { return cell !== "" && cell !== null && cell !== undefined; });
    }) : [];

    return {
      success: true,
      meiji: { headers: meijiHeaders, rows: simbaRows },
      simba: { headers: simbaHeaders, rows: simbaRows },
      lastUpdate: fetchUpdateDate()
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

/* ==========================================================================
   MENU PENGAJUAN (ABSENSI, BS & CN, NOO, INACTIVE, VALIDASI STATUS)
   ========================================================================== */

function submitAbsensiSalesman(formData, userDivisi) {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "568054987");

    var targetRow = getNextRowInCol(sheet, 2, 6);
    var autoNo = targetRow - 5;

    var values = [
      autoNo,
      formData.tgl || Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd"),
      formData.area || "",
      formData.kdSales || "",
      formData.namaSalesman || "",
      formData.izin || "",
      formData.keterangan || "",
      formData.bukti || ""
    ];

    sheet.getRange(targetRow, 1, 1, values.length).setValues([values]);

    return { success: true, message: "Pengajuan Absensi berhasil disimpan dengan NO: " + autoNo };
  } catch (err) {
    return { success: false, message: "Gagal menyimpan: " + err.message };
  }
}

function getAbsensiSalesmanData() {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "568054987");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 5) {
      return { success: true, headers: [], rows: [] };
    }

    var headers = data[4] || [];
    var rows = data.slice(5).filter(function(row) {
      return row.some(function(cell) { return cell !== "" && cell !== null; });
    });

    rows.reverse();

    return { success: true, headers: headers, rows: rows };
  } catch (err) {
    return { success: false, message: err.message };
  }
}
function submitPengajuanBSCN(formData) {
  try {
    var ssId = '19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0';
    var targetGid = 932209069;

    var ss = SpreadsheetApp.openById(ssId);
    var sheets = ss.getSheets();
    var sheet = null;
    for (var i = 0; i < sheets.length; i++) {
      if (sheets[i].getSheetId() === targetGid) {
        sheet = sheets[i];
        break;
      }
    }

    if (!sheet) {
      return { success: false, message: "Sheet dengan GID " + targetGid + " tidak ditemukan." };
    }

    // CARI BARIS KOSONG BERDASARKAN KOLOM B (Kolom 2)
    var colBValues = sheet.getRange("B:B").getValues();
    var lastRow = 1;
    for (var i = colBValues.length - 1; i >= 0; i--) {
      if (colBValues[i][0] !== "") {
        lastRow = i + 1; // Baris terakhir yang ada isinya di Kolom B
        break;
      }
    }
    var targetRow = lastRow + 1; // Baris kosong berikutnya di Kolom B

    // Tulis data HANYA ke kolom yang diinput manual (Lewati F, H, J, dll.)
    sheet.getRange(targetRow, 1).setValue(formData.tgl);        // Kolom A
    sheet.getRange(targetRow, 2).setValue(formData.tugulCn);    // Kolom B
    sheet.getRange(targetRow, 3).setValue(formData.pma);        // Kolom C
    // Kolom D (Nama Toko) dilompati agar rumus tidak terhapus
    sheet.getRange(targetRow, 5).setValue(formData.kodeToko);   // Kolom E

    // Kolom F (Nama Toko) dilompati agar rumus tidak terhapus

    sheet.getRange(targetRow, 7).setValue(formData.kodeItem);   // Kolom G

    // Kolom H (Nama Item) dilompati agar rumus tidak terhapus

    sheet.getRange(targetRow, 9).setValue(formData.qtyRetur);   // Kolom I

    // Kolom J (Value Retur) dilompati agar rumus tidak terhapus

    sheet.getRange(targetRow, 16).setValue(formData.tglExp);    // Kolom P
    sheet.getRange(targetRow, 17).setValue(formData.issue);     // Kolom Q
    sheet.getRange(targetRow, 18).setValue(formData.reason);    // Kolom R

    return { success: true, message: "Pengajuan BS & CN berhasil dikirim!" };

  } catch (error) {
    return { success: false, message: "Error sistem: " + error.toString() };
  }
}

function getPengajuanBSCNData() {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "932209069");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 3) {
      return { success: true, headers: [], rows: [] };
    }

    var headers = data[2] || [];
    var rows = data.slice(3).filter(function(row) {
      var colAAwal = row[0] !== undefined && row[0] !== null ? String(row[0]).trim() : "";
      if (colAAwal === "") return false;

      return row.some(function(cell) { return cell !== "" && cell !== null; });
    });

    rows.reverse();

    return { success: true, headers: headers, rows: rows };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function submitPengajuanNOO(formData) {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "1906718403");

    var targetRow = getNextRowInCol(sheet, 1, 2);
    var timestamp = Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd HH:mm:ss");

    var timeStampFile = Utilities.formatDate(new Date(), "GMT+7", "yyyyMMdd_HHmmss");
    var tokoClean = sanitizeFilename(formData.namaToko);
    var folderId = "1M_wIIXVO7EUQ2aMscY8bu4TqkyscpMiA";

    var urlFotoDepan = uploadImageToDriveCustomFolder(formData.fotoDepan, "DEPAN_" + tokoClean + "_" + timeStampFile + ".jpg", folderId);
    var urlFotoDalam = uploadImageToDriveCustomFolder(formData.fotoDalam, "DALAM_" + tokoClean + "_" + timeStampFile + ".jpg", folderId);
    var urlFotoKtp   = uploadImageToDriveCustomFolder(formData.fotoKtp,   "KTP_" + tokoClean + "_" + timeStampFile + ".jpg", folderId);

    var values = [
      timestamp,
      formData.depo || "",
      formData.namaSales || "",
      formData.namaToko || "",
      formData.namaPemilik || "",
      formData.titikGps || "",
      formData.alamat || "",
      formData.kelurahan || "",
      formData.kecamatan || "",
      formData.kabupaten || "",
      formData.rayon || "",
      formData.cycle || "",
      formData.typeOutlet || "",
      urlFotoDepan,
      urlFotoDalam,
      urlFotoKtp,
      "",
      "MENUNGGU VALIDASI"
    ];

    sheet.getRange(targetRow, 1, 1, values.length).setValues([values]);

    return { success: true, message: "Pengajuan NOO berhasil dikirim & foto tersimpan!" };
  } catch (err) {
    return { success: false, message: "Gagal menyimpan pengajuan NOO: " + err.message };
  }
}

function getPengajuanNOOData() {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "1906718403");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 1) {
      return { success: true, headers: [], rows: [] };
    }

    var headers = data[0] || [];
    var rows = [];
    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      if (row.some(function(cell) { return cell !== "" && cell !== null; })) {
        rows.push({
          sheetRow: r + 1,
          cells: row
        });
      }
    }

    return { success: true, headers: headers, rows: rows };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function submitPengajuanInactive(formData) {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "0");

    var targetRow = getNextRowInCol(sheet, 1, 2);
    var timestamp = Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd HH:mm:ss");

    var timeStampFile = Utilities.formatDate(new Date(), "GMT+7", "yyyyMMdd_HHmmss");
    var tokoClean = sanitizeFilename(formData.namaToko);

    var urlFotoToko = uploadImageToDrive(formData.fotoToko, "INACTIVE_" + tokoClean + "_" + timeStampFile + ".jpg");

    var values = [
      timestamp,
      formData.depo || "",
      formData.kdSales || "",
      formData.namaSalesman || "",
      formData.kdToko || "",
      formData.namaToko || "",
      formData.titikGps || "",
      formData.alamat || "",
      formData.kelurahan || "",
      formData.kecamatan || "",
      formData.kabupaten || "",
      formData.alasanInactive || "",
      urlFotoToko,
      "MENUNGGU VALIDASI"
    ];

    sheet.getRange(targetRow, 1, 1, values.length).setValues([values]);

    return { success: true, message: "Pengajuan Inactive Toko berhasil dikirim & Foto tersimpan!" };
  } catch (err) {
    return { success: false, message: "Gagal menyimpan: " + err.message };
  }
}

function getPengajuanInactiveData() {
  try {
    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var sheet = getSheetByGid(ss, "0");
    var data = sheet.getDataRange().getDisplayValues();

    if (data.length < 1) {
      return { success: true, headers: [], rows: [] };
    }

    var headers = data[0] || [];
    var rows = [];
    for (var r = 1; r < data.length; r++) {
      var row = data[r];
      if (row.some(function(cell) { return cell !== "" && cell !== null; })) {
        rows.push({
          sheetRow: r + 1,
          cells: row
        });
      }
    }

    return { success: true, headers: headers, rows: rows };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function updateStatusPengajuan(type, sheetRow, newStatus, userDivisi) {
  try {
    if (!isAdminOrSupervisor(userDivisi)) {
      return { success: false, message: "Akses Ditolak! Fitur ini khusus Admin atau Supervisor." };
    }

    var ss = SpreadsheetApp.openById("19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0");
    var gid = (type === 'noo') ? "1906718403" : "0";
    var statusCol = (type === 'noo') ? 18 : 14;

    var sheet = getSheetByGid(ss, gid);
    sheet.getRange(sheetRow, statusCol).setValue(newStatus);

    return { success: true, message: "Status " + type.toUpperCase() + " berhasil diperbarui menjadi: " + newStatus };
  } catch (err) {
    return { success: false, message: "Gagal memperbarui status: " + err.message };
  }
}

/* ==========================================================================
   LAPORAN SALESMAN
   Target spreadsheet: Laporan Salesman (gid 1639352754)
   Fungsi lama tidak diubah. Blok ini hanya menambah simpan & baca laporan.
   ========================================================================== */

var LAPORAN_SALESMAN_SS_ID = "1A-k1doDEjYWcF5SbR16NAUHHX2Mx0REJVV2Higd3EsE";
var LAPORAN_SALESMAN_GID = "1639352754";

function getLaporanSalesmanSheet_() {
  return laporanGetSheetByGid_(LAPORAN_SALESMAN_SS_ID, LAPORAN_SALESMAN_GID);
}

/* ==========================================================================
   VALIDASI LAPORAN SALESMAN (alur: Salesman kirim -> Pending -> ASS validasi)
   --------------------------------------------------------------------------
   - Salesman menekan "Kirim Laporan": data disimpan ke sheet staging
     "PENDING LAPORAN SALESMAN" (di spreadsheet yang sama) dengan status
     MENUNGGU VALIDASI, BELUM masuk ke sheet Laporan Salesman utama.
   - ASS / Manager membuka menu Laporan Salesman lalu menekan "Validasi":
     baris pada batch tersebut dipindahkan secara otomatis ke sheet utama
     (kolom A–I: DEPO, KODE SALES, NAMA SALES, KODE ASS, NAMA ASS, BRAND,
     EC, OMSET, TANGGAL) dan status pending menjadi TERVALIDASI.
   ========================================================================== */
var LAPORAN_PENDING_SHEET_NAME = "PENDING LAPORAN SALESMAN";
var LAPORAN_PENDING_HEADERS = [
  "BATCH ID", "WAKTU INPUT", "DEPO", "KODE SALES", "NAMA SALES",
  "KODE ASS", "NAMA ASS", "BRAND", "EC", "OMSET", "TANGGAL",
  "STATUS", "DIVALIDASI OLEH", "WAKTU VALIDASI"
];
var LAPORAN_PENDING_STATUS = {
  pending: "MENUNGGU VALIDASI",
  validated: "TERVALIDASI",
  rejected: "DITOLAK"
};

function getLaporanPendingSheet_(createIfMissing) {
  var nameKey = String(LAPORAN_SALESMAN_SS_ID) + "|name|" + LAPORAN_PENDING_SHEET_NAME;
  if (_LAPORAN_SHEET_CACHE_[nameKey]) return _LAPORAN_SHEET_CACHE_[nameKey];
  var ss = laporanOpenSpreadsheet_(LAPORAN_SALESMAN_SS_ID);
  var sheet = ss.getSheetByName(LAPORAN_PENDING_SHEET_NAME);
  if (!sheet && createIfMissing) {
    try {
      sheet = ss.insertSheet(LAPORAN_PENDING_SHEET_NAME);
    } catch (createErr) {
      // Bisa terjadi bila dua eksekusi membuat sheet bersamaan.
      sheet = ss.getSheetByName(LAPORAN_PENDING_SHEET_NAME);
    }
    if (sheet) {
      try {
        sheet.getRange(1, 1, 1, LAPORAN_PENDING_HEADERS.length).setValues([LAPORAN_PENDING_HEADERS]);
        try { sheet.setFrozenRows(1); } catch (freezeErr) {}
      } catch (headerErr) {}
    }
  }
  if (sheet) _LAPORAN_SHEET_CACHE_[nameKey] = sheet;
  return sheet;
}

var LAPORAN_PENDING_CLEANUP_PROP = "LAPORAN_PENDING_LAST_CLEANUP_DATE";
var _laporanPendingCleanupDoneFor = "";

/** Hapus baris-baris tertentu (nomor baris 1-based) dari bawah ke atas, per blok berurutan. */
function laporanDeleteRowsGrouped_(sheet, rowNumbers) {
  if (!sheet || !rowNumbers || !rowNumbers.length) return 0;
  rowNumbers.sort(function(a, b) { return b - a; });
  var deleted = 0;
  var i = 0;
  while (i < rowNumbers.length) {
    var end = rowNumbers[i];
    var start = end;
    while (i + 1 < rowNumbers.length && rowNumbers[i + 1] === start - 1) {
      i++;
      start = rowNumbers[i];
    }
    var count = end - start + 1;
    try {
      sheet.deleteRows(start, count);
      deleted += count;
    } catch (delErr) {}
    i++;
  }
  return deleted;
}

/**
 * Bersihkan daftar staging PENDING LAPORAN SALESMAN saat pergantian hari (WIB):
 * baris berstatus TERVALIDASI atau DITOLAK dihapus otomatis (sekali per hari).
 * Data yang sudah masuk ke sheet Laporan Salesman utama tidak disentuh.
 */
function ensureLaporanPendingCleanup_() {
  var today = getLoyaltiTodayKey_();
  if (_laporanPendingCleanupDoneFor === today) return { cleaned: 0, skipped: true };
  var props = null;
  try { props = PropertiesService.getScriptProperties(); } catch (e) { props = null; }
  var lastDate = "";
  if (props) {
    try { lastDate = String(props.getProperty(LAPORAN_PENDING_CLEANUP_PROP) || ""); } catch (e2) { lastDate = ""; }
  }
  if (lastDate === today) {
    _laporanPendingCleanupDoneFor = today;
    return { cleaned: 0, skipped: true };
  }

  var cleaned = 0;
  try {
    var sheet = getLaporanPendingSheet_(false);
    if (sheet) {
      var lastRow = sheet.getLastRow();
      if (lastRow >= 2) {
        var statuses = sheet.getRange(2, 12, lastRow - 1, 1).getValues();
        var targets = [];
        for (var i = 0; i < statuses.length; i++) {
          var st = String(statuses[i][0] === undefined || statuses[i][0] === null ? "" : statuses[i][0]).trim().toUpperCase();
          if (st === LAPORAN_PENDING_STATUS.validated.toUpperCase() || st === LAPORAN_PENDING_STATUS.rejected.toUpperCase()) {
            targets.push(i + 2);
          }
        }
        cleaned = laporanDeleteRowsGrouped_(sheet, targets);
        if (cleaned > 0) laporanInvalidateDataCaches_(["laporan", "analisa"]);
      }
    }
  } catch (cleanErr) {}

  if (props) {
    try { props.setProperty(LAPORAN_PENDING_CLEANUP_PROP, today); } catch (e3) {}
  }
  _laporanPendingCleanupDoneFor = today;
  return { cleaned: cleaned };
}

function getLaporanPendingData_() {
  try { ensureLaporanPendingCleanup_(); } catch (cleanErr0) {}
  var sheet = getLaporanPendingSheet_(false);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var lastCol = Math.max(sheet.getLastColumn(), LAPORAN_PENDING_HEADERS.length);
  // Ambil maksimal 400 baris terakhir agar payload tetap ringan.
  var startRow = Math.max(2, lastRow - 399);
  var data = sheet.getRange(startRow, 1, lastRow - startRow + 1, lastCol).getValues();
  var list = [];

  for (var i = 0; i < data.length; i++) {
    var r = data[i] || [];
    var batchId = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
    var brand = String(r[7] === undefined || r[7] === null ? "" : r[7]).trim();
    if (!batchId && !brand) continue;

    var tglRaw = r[10];
    var tglIso = "";
    if (Object.prototype.toString.call(tglRaw) === "[object Date]" && !isNaN(tglRaw.getTime())) {
      tglIso = Utilities.formatDate(tglRaw, "GMT+7", "yyyy-MM-dd");
    } else {
      var tglParsed = parseLaporanTanggalValue_(tglRaw);
      if (Object.prototype.toString.call(tglParsed) === "[object Date]" && !isNaN(tglParsed.getTime())) {
        tglIso = Utilities.formatDate(tglParsed, "GMT+7", "yyyy-MM-dd");
      } else {
        tglIso = String(tglRaw === undefined || tglRaw === null ? "" : tglRaw).trim();
      }
    }

    var waktuRaw = r[1];
    var waktuInput = "";
    if (Object.prototype.toString.call(waktuRaw) === "[object Date]" && !isNaN(waktuRaw.getTime())) {
      waktuInput = Utilities.formatDate(waktuRaw, "GMT+7", "dd/MM/yyyy HH:mm:ss");
    } else {
      waktuInput = String(waktuRaw === undefined || waktuRaw === null ? "" : waktuRaw).trim();
    }

    list.push({
      sheetRow: startRow + i,
      batchId: batchId,
      waktuInput: waktuInput,
      depo: String(r[2] === undefined || r[2] === null ? "" : r[2]).trim(),
      kdSales: String(r[3] === undefined || r[3] === null ? "" : r[3]).trim(),
      namaSales: String(r[4] === undefined || r[4] === null ? "" : r[4]).trim(),
      kdAss: String(r[5] === undefined || r[5] === null ? "" : r[5]).trim(),
      namaAss: String(r[6] === undefined || r[6] === null ? "" : r[6]).trim(),
      brand: brand,
      ec: (r[8] === "" || r[8] === null || r[8] === undefined) ? "" : Number(r[8]),
      omset: (r[9] === "" || r[9] === null || r[9] === undefined) ? "" : Number(r[9]),
      tanggal: tglIso,
      status: String(r[11] === undefined || r[11] === null ? LAPORAN_PENDING_STATUS.pending : r[11]).trim() || LAPORAN_PENDING_STATUS.pending,
      validatedBy: String(r[12] === undefined || r[12] === null ? "" : r[12]).trim(),
      validatedAt: Object.prototype.toString.call(r[13]) === "[object Date]" && !isNaN(r[13].getTime())
        ? Utilities.formatDate(r[13], "GMT+7", "dd/MM/yyyy HH:mm:ss")
        : String(r[13] === undefined || r[13] === null ? "" : r[13]).trim()
    });
  }
  return list;
}

/* Validator = ASS pemilik tim atau Manager/Admin. */
function getLaporanValidatorInfo_(validator) {
  var info = { allowed: false, isAdmin: false, assName: "", label: "" };
  if (!validator) return info;
  var code = String(validator.kdSls || validator.kode || "").trim();
  var div = String(validator.divisi || "").trim().toLowerCase();
  var name = String(validator.namaSls || validator.nama || "").trim();
  var nameLower = name.toLowerCase();

  if (code === "1005" || div.indexOf("admin") !== -1 || div.indexOf("manager") !== -1 ||
      div.indexOf("mgr") !== -1 || nameLower.indexOf("admin") !== -1 || nameLower.indexOf("manager") !== -1) {
    info.allowed = true;
    info.isAdmin = true;
    info.label = name || "Manager";
    return info;
  }

  var keys = Object.keys(LAPORAN_ASSDA_BACKEND);
  var upperName = name.toUpperCase();
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i];
    var keyUpper = key.toUpperCase();
    var kode = String(LAPORAN_ASSDA_BACKEND[key].kode || "").trim();
    if ((kode && code && kode === code) ||
        (upperName && (keyUpper === upperName || keyUpper.indexOf(upperName) !== -1 || upperName.indexOf(keyUpper) !== -1))) {
      info.allowed = true;
      info.assName = key;
      info.label = name || key;
      return info;
    }
  }

  if (div.indexOf("supervisor") !== -1 || div.indexOf("spv") !== -1 || div.indexOf("assda") !== -1) {
    info.allowed = true;
    info.label = name || "ASS";
  }
  return info;
}

/* Pemetaan salesman -> ASS (mirror dari assdaConfig di frontend).
   Dipakai untuk mengisi otomatis kolom Kode ASS / Nama ASS. */
var LAPORAN_ASSDA_BACKEND = {
  "ASSDA - JEFRI SAPUTRA": {
    kode: "1001",
    salesman: ["GDKDA-JUNIARTO", "GDKDA-M SYAWALUDDIN", "AEPDA-IVANSYAH"]
  },
  "ASSDA - HERMAN": {
    kode: "1006",
    salesman: ["GDKDA-AKMAL", "GDKDA-MHD.RIZKI", "GDKDA-S PUTRA HASIBUAN", "GDKDA-HALIMAH", "GDKDA-HAEKAL RAHMAN"]
  },
  "ASSDA - ANDRI PRATAMA": {
    kode: "1002",
    salesman: ["GDKDA-SUARA MAHARDIKA", "GDKDA-RAAMAN TOBY", "AEPDA-WAHYUDI", "GDKDA-PUTRA", "GDKDA-ADRI", "GDKDA-AZRA"]
  },
  "ASSDA - RAJA HARI MUKTI": {
    kode: "1003",
    salesman: ["GDKDA-AHMAD ERWIN", "GDKDA-REZA GANDA SAPUTRA", "AEPDA-RIDHO", "GDKDA-RENDY A PRADANA", "GDKDA-FAISAL AKBAR HSB", "GDKDA-SONI RANU"]
  },
  "ASSDA - TEGUH PRIHATIN": {
    kode: "1004",
    salesman: ["AEPDA-ADAN SAPUTRA", "GDKDA-IRWAN JUNIARDI", "GDKDA-Yogi Prayuda", "GDKDA-ANDIKA ERFIAN", "GDKDA-GUSTI KARAN"]
  }
};

function getLaporanAssNameBackend_(kdSales, namaSales) {
  var kd = String(kdSales || "").trim().toLowerCase();
  var nama = String(namaSales || "").trim().toLowerCase();
  var keys = Object.keys(LAPORAN_ASSDA_BACKEND);
  var i, j, salesList, salesKey;

  for (i = 0; i < keys.length; i++) {
    salesList = LAPORAN_ASSDA_BACKEND[keys[i]].salesman || [];
    for (j = 0; j < salesList.length; j++) {
      salesKey = String(salesList[j] || "").trim().toLowerCase();
      if (!salesKey) continue;
      if ((kd && salesKey === kd) || (nama && salesKey === nama)) return keys[i];
    }
  }

  for (i = 0; i < keys.length; i++) {
    salesList = LAPORAN_ASSDA_BACKEND[keys[i]].salesman || [];
    for (j = 0; j < salesList.length; j++) {
      salesKey = String(salesList[j] || "").trim().toLowerCase();
      if (!salesKey || salesKey.length < 4) continue;
      if ((kd && (salesKey.indexOf(kd) !== -1 || kd.indexOf(salesKey) !== -1)) ||
          (nama && (salesKey.indexOf(nama) !== -1 || nama.indexOf(salesKey) !== -1))) {
        return keys[i];
      }
    }
  }

  return "LAINNYA";
}

function getLaporanAssKodeBackend_(assName) {
  var target = String(assName || "").trim().toUpperCase();
  if (!target) return "";
  var keys = Object.keys(LAPORAN_ASSDA_BACKEND);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toUpperCase() === target) return LAPORAN_ASSDA_BACKEND[keys[i]].kode || "";
  }
  return "";
}

function ensureLaporanSalesmanLayout_(sheet) {
  var targetHeaders = ["DEPO", "KODE SALES", "NAMA SALES", "KODE ASS", "NAMA ASS", "BRAND", "EC", "OMSET", "TANGGAL"];
  var lastRow = sheet.getLastRow();
  if (lastRow === 0) {
    sheet.getRange(1, 1, 1, 9).setValues([targetHeaders]);
    return;
  }
  var lastCol = Math.max(sheet.getLastColumn(), 9);
  // Cukup baca baris header dulu; baca seluruh sheet hanya saat migrasi layout lama.
  var header = sheet.getRange(1, 1, 1, lastCol).getValues()[0] || [];
  var dHeader = String(header[3] === undefined || header[3] === null ? "" : header[3]).trim().toUpperCase();

  // Sudah memakai urutan baru -> cukup rapikan label header bila perlu
  if (dHeader === "KODE ASS") {
    var needHeaderFix = false;
    for (var i = 0; i < targetHeaders.length; i++) {
      if (String(header[i] === undefined || header[i] === null ? "" : header[i]).trim().toUpperCase() !== targetHeaders[i]) {
        needHeaderFix = true;
        break;
      }
    }
    if (needHeaderFix) {
      sheet.getRange(1, 1, 1, 9).setValues([targetHeaders]);
      laporanInvalidateDataCaches_(["laporan", "analisa"]);
    }
    return;
  }

  // Layout lama -> migrasi ke urutan baru.
  // Layout lama: DEPO, KODE SALES, NAMA SALES, BRAND, EC, OMSET, TANGGAL[, KODE ASS, NAMA ASS]
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var hHeader = String(header[7] === undefined || header[7] === null ? "" : header[7]).trim().toUpperCase();
  var hasAssColumns = hHeader === "KODE ASS";
  var output = [targetHeaders];

  for (var r = 1; r < values.length; r++) {
    var row = values[r] || [];
    var hasData = row.some(function(cell) {
      return cell !== "" && cell !== null && cell !== undefined;
    });

    if (!hasData) {
      output.push(["", "", "", "", "", "", "", "", ""]);
      continue;
    }

    var depo = row[0];
    var kdSales = row[1];
    var namaSales = row[2];
    var brand = row[3];
    var ec = row[4];
    var omset = row[5];
    var tanggal = row[6];
    var kdAss = hasAssColumns ? row[7] : "";
    var namaAss = hasAssColumns ? row[8] : "";

    var kdAssStr = String(kdAss === undefined || kdAss === null ? "" : kdAss).trim();
    var namaAssStr = String(namaAss === undefined || namaAss === null ? "" : namaAss).trim();
    if (!namaAssStr) namaAssStr = getLaporanAssNameBackend_(kdSales, namaSales);
    if (!kdAssStr) kdAssStr = getLaporanAssKodeBackend_(namaAssStr);

    output.push([depo, kdSales, namaSales, kdAssStr, namaAssStr, brand, ec, omset, tanggal]);
  }

  sheet.getRange(1, 1, output.length, 9).setValues(output);
  laporanInvalidateDataCaches_(["laporan", "analisa"]);
}

/* Jalankan sekali dari editor Apps Script bila ingin langsung
   menyesuaikan header & menggeser data lama tanpa membuka aplikasi. */
function migrateLaporanSalesmanLayout() {
  try {
    var sheet = getLaporanSalesmanSheet_();
    ensureLaporanSalesmanLayout_(sheet);
    return { success: true, message: "Layout Laporan Salesman berhasil disesuaikan." };
  } catch (err) {
    return { success: false, message: "Gagal menyesuaikan layout: " + err.message };
  }
}

/**
 * Ubah teks tanggal laporan menjadi objek Date agar tidak salah baca
 * hari/bulan oleh Google Sheets (format sheet dd/mmm/yyyy).
 */
function parseLaporanTanggalValue_(value) {
  var str = String(value === undefined || value === null ? "" : value).trim();
  if (!str) return "";

  var m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

  m = str.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));

  m = str.match(/^(\d{1,2})[\s\-\/.]+([A-Za-z]+)[\s\-\/.]+(\d{4})/);
  if (m) {
    var monthMap = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, mei: 4, jun: 5, jul: 6, aug: 7, agu: 7, agt: 7, sep: 8, oct: 9, okt: 9, nov: 10, dec: 11, des: 11 };
    var monthIdx = monthMap[m[2].slice(0, 3).toLowerCase()];
    if (monthIdx !== undefined) return new Date(Number(m[3]), monthIdx, Number(m[1]));
  }

  var parsed = new Date(str);
  if (!isNaN(parsed.getTime())) return parsed;
  return str;
}

function submitLaporanSalesman(formData) {
  try {
    if (!formData) {
      return { success: false, message: "Data laporan kosong." };
    }

    var depo = String(formData.depo || "").trim();
    var kdSales = String(formData.kdSales || "").trim();
    var namaSales = String(formData.namaSales || "").trim();
    var tanggal = parseLaporanTanggalValue_(formData.tanggal || Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy"));
    var kdAss = String(formData.kdAss || "").trim();
    var namaAss = String(formData.namaAss || "").trim();
    var items = formData.items || [];

    if (!namaAss) namaAss = getLaporanAssNameBackend_(kdSales, namaSales);
    if (!kdAss) kdAss = getLaporanAssKodeBackend_(namaAss);

    if (!depo || !kdSales || !namaSales) {
      return { success: false, message: "Depo, Kode Sales, dan Nama Sales wajib terisi dari akun login." };
    }

    if (!items.length) {
      return { success: false, message: "Tidak ada data brand yang dikirim." };
    }

    var values = [];
    items.forEach(function(item) {
      var brand = String(item && item.brand ? item.brand : "").trim();
      if (!brand) return;

      var ecRaw = item.ec;
      var omsetRaw = item.omset;
      var ec = (ecRaw === "" || ecRaw === null || ecRaw === undefined) ? "" : Number(ecRaw);
      var omset = (omsetRaw === "" || omsetRaw === null || omsetRaw === undefined) ? "" : Number(omsetRaw);

      if (ec !== "" && (isNaN(ec) || ec < 0)) return;
      if (omset !== "" && (isNaN(omset) || omset < 0)) return;
      if (ec === "" && omset === "") return;

      values.push([depo, kdSales, namaSales, kdAss, namaAss, brand, ec, omset, tanggal]);
    });

    if (!values.length) {
      return { success: false, message: "Isi minimal satu nilai EC atau Omset yang valid." };
    }

    // Simpan ke sheet staging (pending) — belum masuk ke sheet Laporan Salesman utama.
    var pendingSheet = getLaporanPendingSheet_(true);
    if (!pendingSheet) {
      return { success: false, message: "Sheet staging PENDING LAPORAN SALESMAN tidak dapat dibuat." };
    }

    var now = new Date();
    var batchId = Utilities.formatDate(now, "GMT+7", "yyyyMMddHHmmss") + "-" +
      String(kdSales || "0").replace(/\s+/g, "") + "-" +
      String(Math.floor(Math.random() * 9000) + 1000);
    var pendingValues = values.map(function(v) {
      return [batchId, now, v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], LAPORAN_PENDING_STATUS.pending, "", ""];
    });
    var targetRow = getNextRowInCol(pendingSheet, 1, 2);
    pendingSheet.getRange(targetRow, 1, pendingValues.length, LAPORAN_PENDING_HEADERS.length).setValues(pendingValues);
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    return {
      success: true,
      batchId: batchId,
      rowCount: values.length,
      message: values.length + " baris laporan berhasil dikirim dan menunggu validasi ASS."
    };
  } catch (err) {
    return { success: false, message: "Gagal menyimpan Laporan Salesman: " + err.message };
  }
}

/**
 * Validasi laporan pending oleh ASS/Manager.
 * Memindahkan seluruh baris pada batchId ke sheet Laporan Salesman utama (A–I)
 * lalu menandai baris pending sebagai TERVALIDASI.
 */
function validateLaporanPending(batchId, validator) {
  try {
    var batch = String(batchId || "").trim();
    if (!batch) return { success: false, message: "Batch laporan tidak valid." };

    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat memvalidasi laporan." };
    }

    var pendingSheet = getLaporanPendingSheet_(false);
    if (!pendingSheet) return { success: false, message: "Belum ada laporan yang menunggu validasi." };
    var lastRow = pendingSheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Belum ada laporan yang menunggu validasi." };

    var width = LAPORAN_PENDING_HEADERS.length;
    var data = pendingSheet.getRange(2, 1, lastRow - 1, width).getValues();
    var matched = [];
    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      var rStatus = String(r[11] === undefined || r[11] === null ? "" : r[11]).trim().toUpperCase();
      if (rBatch !== batch) continue;
      if (rStatus && rStatus !== LAPORAN_PENDING_STATUS.pending) continue;
      matched.push({ index: i, row: r });
    }

    if (!matched.length) {
      return { success: false, message: "Laporan tidak ditemukan atau sudah divalidasi. Muat ulang data." };
    }

    if (!auth.isAdmin && auth.assName) {
      var authUpper = auth.assName.toUpperCase();
      for (var m = 0; m < matched.length; m++) {
        var rowAss = String(matched[m].row[6] === undefined || matched[m].row[6] === null ? "" : matched[m].row[6]).trim();
        if (!rowAss) rowAss = getLaporanAssNameBackend_(matched[m].row[3], matched[m].row[4]);
        if (String(rowAss).toUpperCase() !== authUpper) {
          return { success: false, message: "Laporan ini milik tim ASS lain, tidak dapat Anda validasi." };
        }
      }
    }

    var mainSheet = getLaporanSalesmanSheet_();
    ensureLaporanSalesmanLayout_(mainSheet);
    var mainValues = matched.map(function(item) {
      var r = item.row;
      return [r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10]];
    });
    var targetRow = getNextRowInCol(mainSheet, 2, 2);
    mainSheet.getRange(targetRow, 1, mainValues.length, 9).setValues(mainValues);

    var now = new Date();
    var validatorLabel = String(auth.label || (validator && validator.namaSls) || "").trim() || (auth.isAdmin ? "Manager" : "ASS");
    for (var k = 0; k < matched.length; k++) {
      var pendingRowNumber = matched[k].index + 2;
      pendingSheet.getRange(pendingRowNumber, 12, 1, 3).setValues([[
        LAPORAN_PENDING_STATUS.validated,
        validatorLabel,
        now
      ]]);
    }
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    return {
      success: true,
      rowCount: mainValues.length,
      targetRow: targetRow,
      message: mainValues.length + " baris laporan berhasil divalidasi dan masuk ke Google Sheet Laporan Salesman."
    };
  } catch (err) {
    return { success: false, message: "Gagal memvalidasi laporan: " + err.message };
  }
}

/** Tolak laporan pending (tidak masuk ke sheet utama). */
function rejectLaporanPending(batchId, validator) {
  try {
    var batch = String(batchId || "").trim();
    if (!batch) return { success: false, message: "Batch laporan tidak valid." };

    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat menolak laporan." };
    }

    var pendingSheet = getLaporanPendingSheet_(false);
    if (!pendingSheet) return { success: false, message: "Belum ada laporan yang menunggu validasi." };
    var lastRow = pendingSheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Belum ada laporan yang menunggu validasi." };

    var width = LAPORAN_PENDING_HEADERS.length;
    var data = pendingSheet.getRange(2, 1, lastRow - 1, width).getValues();
    var matched = [];
    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      var rStatus = String(r[11] === undefined || r[11] === null ? "" : r[11]).trim().toUpperCase();
      if (rBatch !== batch) continue;
      if (rStatus && rStatus !== LAPORAN_PENDING_STATUS.pending) continue;
      matched.push({ index: i, row: r });
    }

    if (!matched.length) {
      return { success: false, message: "Laporan tidak ditemukan atau sudah diproses. Muat ulang data." };
    }

    if (!auth.isAdmin && auth.assName) {
      var authUpper = auth.assName.toUpperCase();
      for (var m = 0; m < matched.length; m++) {
        var rowAss = String(matched[m].row[6] === undefined || matched[m].row[6] === null ? "" : matched[m].row[6]).trim();
        if (!rowAss) rowAss = getLaporanAssNameBackend_(matched[m].row[3], matched[m].row[4]);
        if (String(rowAss).toUpperCase() !== authUpper) {
          return { success: false, message: "Laporan ini milik tim ASS lain, tidak dapat Anda tolak." };
        }
      }
    }

    var now = new Date();
    var validatorLabel = String(auth.label || (validator && validator.namaSls) || "").trim() || (auth.isAdmin ? "Manager" : "ASS");
    for (var k = 0; k < matched.length; k++) {
      var pendingRowNumber = matched[k].index + 2;
      pendingSheet.getRange(pendingRowNumber, 12, 1, 3).setValues([[
        LAPORAN_PENDING_STATUS.rejected,
        validatorLabel,
        now
      ]]);
    }
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    return {
      success: true,
      rowCount: matched.length,
      message: matched.length + " baris laporan ditolak dan tidak masuk ke Google Sheet Laporan Salesman."
    };
  } catch (err) {
    return { success: false, message: "Gagal menolak laporan: " + err.message };
  }
}

function laporanPendingAssNameForRow_(row) {
  var r = row || [];
  var rowAss = String(r[6] === undefined || r[6] === null ? "" : r[6]).trim();
  if (!rowAss) rowAss = getLaporanAssNameBackend_(r[3], r[4]);
  return String(rowAss || "").trim();
}

function laporanPendingUpdateStatuses_(sheet, matched, status, validatorLabel) {
  if (!matched || !matched.length) return;
  var now = new Date();
  var i = 0;
  while (i < matched.length) {
    var startIndex = matched[i].index;
    var count = 1;
    while (i + count < matched.length && matched[i + count].index === startIndex + count) count++;
    var values = [];
    for (var k = 0; k < count; k++) values.push([status, validatorLabel, now]);
    sheet.getRange(startIndex + 2, 12, count, 3).setValues(values);
    i += count;
  }
}

/**
 * Validasi SEMUA laporan pending sekaligus oleh ASS/Manager.
 * ASS hanya memproses laporan timnya sendiri; Manager/Admin memproses semua.
 */
function validateAllLaporanPending(validator) {
  try {
    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat memvalidasi laporan." };
    }

    var pendingSheet = getLaporanPendingSheet_(false);
    if (!pendingSheet) return { success: false, message: "Belum ada laporan yang menunggu validasi." };
    var lastRow = pendingSheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Belum ada laporan yang menunggu validasi." };

    var width = LAPORAN_PENDING_HEADERS.length;
    var data = pendingSheet.getRange(2, 1, lastRow - 1, width).getValues();
    var matched = [];
    var batchSet = {};
    var authUpper = auth.assName ? String(auth.assName).toUpperCase() : "";

    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      if (!rBatch) continue;
      var rStatus = String(r[11] === undefined || r[11] === null ? "" : r[11]).trim().toUpperCase();
      if (rStatus && rStatus !== LAPORAN_PENDING_STATUS.pending) continue;
      if (!auth.isAdmin && auth.assName) {
        if (laporanPendingAssNameForRow_(r).toUpperCase() !== authUpper) continue;
      }
      matched.push({ index: i, row: r });
      batchSet[rBatch] = true;
    }

    if (!matched.length) {
      return { success: false, message: "Tidak ada laporan menunggu validasi yang dapat Anda proses." };
    }

    var mainSheet = getLaporanSalesmanSheet_();
    ensureLaporanSalesmanLayout_(mainSheet);
    var mainValues = matched.map(function(item) {
      var r = item.row;
      return [r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10]];
    });
    var targetRow = getNextRowInCol(mainSheet, 2, 2);
    mainSheet.getRange(targetRow, 1, mainValues.length, 9).setValues(mainValues);

    var validatorLabel = String(auth.label || (validator && validator.namaSls) || "").trim() || (auth.isAdmin ? "Manager" : "ASS");
    laporanPendingUpdateStatuses_(pendingSheet, matched, LAPORAN_PENDING_STATUS.validated, validatorLabel);
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    var batchCount = Object.keys(batchSet).length;
    return {
      success: true,
      rowCount: mainValues.length,
      batchCount: batchCount,
      targetRow: targetRow,
      message: mainValues.length + " baris laporan (" + batchCount + " pengiriman) berhasil divalidasi dan masuk ke Google Sheet Laporan Salesman."
    };
  } catch (err) {
    return { success: false, message: "Gagal memvalidasi semua laporan: " + err.message };
  }
}

/** Tolak SEMUA laporan pending sekaligus (tidak masuk ke sheet utama). */
function rejectAllLaporanPending(validator) {
  try {
    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat menolak laporan." };
    }

    var pendingSheet = getLaporanPendingSheet_(false);
    if (!pendingSheet) return { success: false, message: "Belum ada laporan yang menunggu validasi." };
    var lastRow = pendingSheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Belum ada laporan yang menunggu validasi." };

    var width = LAPORAN_PENDING_HEADERS.length;
    var data = pendingSheet.getRange(2, 1, lastRow - 1, width).getValues();
    var matched = [];
    var authUpper = auth.assName ? String(auth.assName).toUpperCase() : "";

    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      if (!rBatch) continue;
      var rStatus = String(r[11] === undefined || r[11] === null ? "" : r[11]).trim().toUpperCase();
      if (rStatus && rStatus !== LAPORAN_PENDING_STATUS.pending) continue;
      if (!auth.isAdmin && auth.assName) {
        if (laporanPendingAssNameForRow_(r).toUpperCase() !== authUpper) continue;
      }
      matched.push({ index: i, row: r });
    }

    if (!matched.length) {
      return { success: false, message: "Tidak ada laporan menunggu validasi yang dapat Anda proses." };
    }

    var validatorLabel = String(auth.label || (validator && validator.namaSls) || "").trim() || (auth.isAdmin ? "Manager" : "ASS");
    laporanPendingUpdateStatuses_(pendingSheet, matched, LAPORAN_PENDING_STATUS.rejected, validatorLabel);
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    return {
      success: true,
      rowCount: matched.length,
      message: matched.length + " baris laporan ditolak dan tidak masuk ke Google Sheet Laporan Salesman."
    };
  } catch (err) {
    return { success: false, message: "Gagal menolak semua laporan: " + err.message };
  }
}

/**
 * Edit laporan pending (status MENUNGGU VALIDASI) oleh salesman pemilik.
 * Seluruh baris pada batchId diganti dengan data terbaru; bukan menambah batch baru.
 */
function updateLaporanPendingBatch(batchId, formData, editor) {
  try {
    var batch = String(batchId || "").trim();
    if (!batch) return { success: false, message: "Batch laporan tidak valid." };
    if (!formData) return { success: false, message: "Data revisi kosong." };
    if (!editor) return { success: false, message: "Sesi login tidak ditemukan. Silakan login kembali." };

    var pendingSheet = getLaporanPendingSheet_(false);
    if (!pendingSheet) return { success: false, message: "Data laporan pending tidak ditemukan." };
    var lastRow = pendingSheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Data laporan pending tidak ditemukan." };

    var width = LAPORAN_PENDING_HEADERS.length;
    var data = pendingSheet.getRange(2, 1, lastRow - 1, width).getValues();
    var matched = [];
    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      if (rBatch !== batch) continue;
      matched.push({ index: i, row: r });
    }

    if (!matched.length) {
      return { success: false, message: "Laporan pending tidak ditemukan. Muat ulang data." };
    }

    var editorKd = String(editor.kdSls || editor.kode || "").trim();
    var editorNama = String(editor.namaSls || editor.nama || "").trim();

    for (var m = 0; m < matched.length; m++) {
      var row = matched[m].row;
      var rStatus = String(row[11] === undefined || row[11] === null ? "" : row[11]).trim().toUpperCase();
      if (rStatus && rStatus !== LAPORAN_PENDING_STATUS.pending) {
        return { success: false, message: "Laporan sudah divalidasi atau ditolak ASS dan tidak dapat diedit." };
      }
      var rowKd = String(row[3] === undefined || row[3] === null ? "" : row[3]).trim();
      var rowNama = String(row[4] === undefined || row[4] === null ? "" : row[4]).trim();
      var isOwner = (editorKd && rowKd && editorKd === rowKd) ||
        (editorNama && rowNama && editorNama === rowNama);
      if (!isOwner) {
        return { success: false, message: "Hanya salesman pemilik laporan yang dapat mengedit laporan pending." };
      }
      // Pastikan baris batch berurutan agar bisa diganti sebagai satu blok.
      if (matched[m].index !== matched[0].index + m) {
        return { success: false, message: "Struktur data pending tidak berurutan. Hubungi admin." };
      }
    }

    // Identitas diambil dari baris lama (tidak dapat diubah dari form edit).
    var first = matched[0].row;
    var waktuInputLama = first[1];
    var depo = String(first[2] === undefined || first[2] === null ? "" : first[2]).trim();
    var kdSales = String(first[3] === undefined || first[3] === null ? "" : first[3]).trim();
    var namaSales = String(first[4] === undefined || first[4] === null ? "" : first[4]).trim();
    var kdAss = String(first[5] === undefined || first[5] === null ? "" : first[5]).trim();
    var namaAss = String(first[6] === undefined || first[6] === null ? "" : first[6]).trim();
    if (!namaAss) namaAss = getLaporanAssNameBackend_(kdSales, namaSales);
    if (!kdAss) kdAss = getLaporanAssKodeBackend_(namaAss);

    var existingTanggal = first[10];
    var tanggalBaru = (formData.tanggal !== undefined && formData.tanggal !== null && String(formData.tanggal).trim() !== "")
      ? parseLaporanTanggalValue_(formData.tanggal)
      : existingTanggal;

    var items = formData.items || [];
    var newRows = [];
    for (var n = 0; n < items.length; n++) {
      var item = items[n] || {};
      var brand = String(item.brand || "").trim();
      if (!brand) continue;

      var ecRaw = item.ec;
      var omsetRaw = item.omset;
      var ec = (ecRaw === "" || ecRaw === null || ecRaw === undefined) ? "" : Number(ecRaw);
      var omset = (omsetRaw === "" || omsetRaw === null || omsetRaw === undefined) ? "" : Number(omsetRaw);

      if (ec !== "" && (isNaN(ec) || ec < 0)) {
        return { success: false, message: "Nilai EC untuk brand " + brand + " tidak valid." };
      }
      if (omset !== "" && (isNaN(omset) || omset < 0)) {
        return { success: false, message: "Nilai Omset untuk brand " + brand + " tidak valid." };
      }
      if (ec === "" && omset === "") continue;

      newRows.push([
        batch, waktuInputLama, depo, kdSales, namaSales, kdAss, namaAss,
        brand, ec, omset, tanggalBaru, LAPORAN_PENDING_STATUS.pending, "", ""
      ]);
    }

    if (!newRows.length) {
      return { success: false, message: "Isi minimal satu nilai EC atau Omset yang valid." };
    }

    var startRowNumber = matched[0].index + 2;
    var oldCount = matched.length;
    var newCount = newRows.length;

    if (newCount > oldCount) {
      pendingSheet.insertRowsAfter(startRowNumber + oldCount - 1, newCount - oldCount);
    }
    pendingSheet.getRange(startRowNumber, 1, newCount, LAPORAN_PENDING_HEADERS.length).setValues(newRows);
    if (newCount < oldCount) {
      pendingSheet.deleteRows(startRowNumber + newCount, oldCount - newCount);
    }
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    var pendingAfter = [];
    try { pendingAfter = getLaporanPendingData_(); } catch (pendingErr) { pendingAfter = []; }

    return {
      success: true,
      batchId: batch,
      rowCount: newCount,
      pending: pendingAfter,
      message: newCount + " baris laporan pending berhasil diperbarui dan masih menunggu validasi ASS."
    };
  } catch (err) {
    return { success: false, message: "Gagal memperbarui laporan pending: " + err.message };
  }
}

function normalizeLaporanResponseValue_(value) {
  if (value === undefined || value === null) return "";
  if (Object.prototype.toString.call(value) === "[object Date]") {
    if (isNaN(value.getTime())) return "";
    return Utilities.formatDate(value, "GMT+7", "dd-MMM-yyyy");
  }
  return value;
}

function getLaporanSalesmanData(forceRefresh) {
  try { ensureLaporanPendingCleanup_(); } catch (cleanupErr) {}
  var cacheKey = laporanCacheKey_("laporan", "salesman_data");
  if (!forceRefresh) {
    var cached = laporanCacheGet_(cacheKey);
    if (cached && cached.success) return cached;
  }
  var lastMessage = "";
  for (var attempt = 0; attempt < 3; attempt++) {
    var result = getLaporanSalesmanDataOnce_();
    if (result && result.success) {
      cacheKey = laporanCacheKey_("laporan", "salesman_data");
      laporanCachePut_(cacheKey, result, LAPORAN_CACHE_TTL_SECONDS);
      return result;
    }
    lastMessage = result && result.message ? result.message : "";
    if (attempt < 2) Utilities.sleep(600);
  }
  return { success: false, message: lastMessage || "Gagal membaca Laporan Salesman." };
}

function getLaporanSalesmanDataOnce_() {
  try {
    var sheet = getLaporanSalesmanSheet_();
    ensureLaporanSalesmanLayout_(sheet);
    var data = sheet.getDataRange().getValues();

    if (!data || data.length === 0) {
      var pendingOnly = [];
      try { pendingOnly = getLaporanPendingData_(); } catch (pendingErr1) { pendingOnly = []; }
      return {
        success: true,
        headers: [],
        rows: [],
        pending: pendingOnly,
        lastUpdate: Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy HH:mm:ss")
      };
    }

    var headers = (data[0] || []).map(normalizeLaporanResponseValue_);
    var rows = [];

    for (var r = 1; r < data.length; r++) {
      var row = data[r] || [];
      var hasData = false;
      for (var c = 0; c < row.length; c++) {
        if (row[c] !== "" && row[c] !== null && row[c] !== undefined) { hasData = true; break; }
      }
      if (hasData) {
        rows.push({
          sheetRow: r + 1,
          cells: row.map(normalizeLaporanResponseValue_)
        });
      }
    }

    rows.reverse();

    // Data staging yang belum/tidak divalidasi ASS (status MENUNGGU VALIDASI / DITOLAK).
    var pending = [];
    try { pending = getLaporanPendingData_(); } catch (pendingErr) { pending = []; }

    return {
      success: true,
      headers: headers,
      rows: rows,
      pending: pending,
      lastUpdate: Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy HH:mm:ss")
    };
  } catch (err) {
    return { success: false, message: "Gagal membaca Laporan Salesman: " + err.message };
  }
}

function updateLaporanSalesmanRow(formData) {
  try {
    if (!formData) {
      return { success: false, message: "Data revisi kosong." };
    }

    var sheetRow = Number(formData.sheetRow);
    if (!sheetRow || sheetRow < 2) {
      return { success: false, message: "Nomor baris laporan tidak valid." };
    }

    var depo = String(formData.depo || "").trim();
    var kdSales = String(formData.kdSales || "").trim();
    var namaSales = String(formData.namaSales || "").trim();
    var brand = String(formData.brand || "").trim();
    var kdAss = String(formData.kdAss || "").trim();
    var namaAss = String(formData.namaAss || "").trim();

    if (!namaAss) namaAss = getLaporanAssNameBackend_(kdSales, namaSales);
    if (!kdAss) kdAss = getLaporanAssKodeBackend_(namaAss);

    if (!depo || !kdSales || !namaSales || !brand) {
      return { success: false, message: "Depo, Kode Sales, Nama Sales, dan Brand wajib terisi." };
    }

    var ecRaw = formData.ec;
    var omsetRaw = formData.omset;
    var ec = (ecRaw === "" || ecRaw === null || ecRaw === undefined) ? "" : Number(ecRaw);
    var omset = (omsetRaw === "" || omsetRaw === null || omsetRaw === undefined) ? "" : Number(omsetRaw);

    if (ec !== "" && (isNaN(ec) || ec < 0)) {
      return { success: false, message: "Nilai EC tidak valid." };
    }
    if (omset !== "" && (isNaN(omset) || omset < 0)) {
      return { success: false, message: "Nilai Omset tidak valid." };
    }
    if (ec === "" && omset === "") {
      return { success: false, message: "Isi minimal satu nilai EC atau Omset." };
    }

    var sheet = getLaporanSalesmanSheet_();
    ensureLaporanSalesmanLayout_(sheet);
    if (sheetRow > sheet.getLastRow()) {
      return { success: false, message: "Baris laporan tidak ditemukan. Muat ulang data terlebih dahulu." };
    }

    var existing = sheet.getRange(sheetRow, 1, 1, 9).getValues()[0] || [];
    var existingHasData = existing.some(function(cell) {
      return cell !== "" && cell !== null && cell !== undefined;
    });

    if (!existingHasData) {
      return { success: false, message: "Baris laporan sudah tidak ada. Muat ulang data terlebih dahulu." };
    }

    if (String(existing[1]).trim() !== kdSales || String(existing[2]).trim() !== namaSales) {
      return { success: false, message: "Data sales pada baris tidak cocok. Muat ulang data terlebih dahulu." };
    }

    var existingTanggal = normalizeLaporanResponseValue_(existing[8]);
    var tanggalBaru = (formData.tanggal !== undefined && formData.tanggal !== null && String(formData.tanggal).trim() !== "")
      ? parseLaporanTanggalValue_(formData.tanggal)
      : existingTanggal;
    var newValues = [depo, kdSales, namaSales, kdAss, namaAss, brand, ec, omset, tanggalBaru];
    sheet.getRange(sheetRow, 1, 1, 9).setValues([newValues]);
    laporanInvalidateDataCaches_(["laporan", "analisa"]);

    return {
      success: true,
      message: "Laporan baris " + sheetRow + " berhasil diperbarui tanpa menambah baris baru.",
      row: {
        sheetRow: sheetRow,
        // google.script.run tidak boleh menerima Date di return value;
        // samakan format sel dengan getLaporanSalesmanData (tanggal jadi teks).
        cells: newValues.map(function(cell) { return normalizeLaporanResponseValue_(cell); })
      }
    };
  } catch (err) {
    return { success: false, message: "Gagal memperbarui Laporan Salesman: " + err.message };
  }
}

/* ==========================================================================
   LAPORAN LOYALTI
   --------------------------------------------------------------------------
   Sumber data:
   - Plan Loyalti 15jt UP/Down : sheet KONSEP (gid 639460321)
   - Daftar toko               : sheet M LOYALTY kolom C-H (gid 346592707)
   - Monitoring Loyalti        : gabungan daftar toko + plan/realisasi

   Halaman UP menampilkan toko dengan PLAN >= 15 juta.
   Halaman Down menampilkan toko dengan PLAN < 15 juta (termasuk toko yang
   belum diisi plan-nya) sehingga seluruh daftar toko tetap terlihat.
   ========================================================================== */

var LOYALTI_SPREADSHEET_ID = "1yqTKJqDPMP_g2U-ZrneOjTWgSTiN5XyJcxC6WZxHb2k";

var LOYALTI_STORE_LIST_SOURCE = {
  ssId: LOYALTI_SPREADSHEET_ID,
  gid: "346592707", // M LOYALTY
  headerRow: 1,
  startColumn: 3,   // kolom C
  endColumn: 8      // kolom H
};

var LOYALTI_KONSEP_MIRROR = {
  ssId: LOYALTI_SPREADSHEET_ID,
  gid: "639460321", // KONSEP
  headerRow: 3,
  dataStartRow: 4
};

var LOYALTI_DATA_SOURCES = {
  planUp: {
    // Plan Loyalti 15jt UP — kolom B–W, header baris 5, subheader baris 7, data baris 9.
    // B KODE SALES, C NAMA SALES, D KODE ASS, E AREA, F KODE OUTLET, G NAMA OUTLET,
    // H TARGET, I KELAS, J PLAN, K REAL, L VOUCHER, M TOTAL, N %, O KETERANGAN,
    // P–W Stok Toko (WFR2K s/d PASTA 500).
    ssId: LOYALTI_SPREADSHEET_ID,
    gid: "218046208",
    headerRow: 5,
    subHeaderRow: 7,
    dataStartRow: 9,
    startColumn: 2,  // kolom B
    endColumn: 23,   // kolom W
    skipBlankFirstColumn: true,
    mirror: LOYALTI_KONSEP_MIRROR,
    planMode: "all",
    planThreshold: 15
  },
  planDown: {
    // Plan Loyalti 15jt DOWN — kolom B–O, header baris 5, subheader baris 7, data baris 9.
    // B KODE SALES, C NAMA SALES, D KODE ASS, E AREA, F KODE OUTLET, G NAMA OUTLET,
    // H TARGET, I KELAS, J PLAN, K REAL, L VOUCHER, M TOTAL, N %, O KETERANGAN.
    ssId: LOYALTI_SPREADSHEET_ID,
    gid: "214133200",
    headerRow: 5,
    subHeaderRow: 7,
    dataStartRow: 9,
    startColumn: 2,  // kolom B
    endColumn: 15,   // kolom O
    skipBlankFirstColumn: true,
    filterRayonHariIni: true, // hanya toko dengan RAYON sesuai hari ini
    planMode: "all",
    planThreshold: 15
  },
  // Sumber pemetaan KODE OUTLET -> RAYON untuk Plan Loyalti 15jt Down
  // (sheet TARGET LOYALTY F, gid 1492936332, header baris 3, data mulai baris 5).
  // Kolom E = KODEOUTLET, kolom AF = RAYON (R01–R06).
  rayonDown: {
    ssId: LOYALTI_SPREADSHEET_ID,
    gid: "1492936332",
    headerRow: 3,
    dataStartRow: 5,
    kodeColumn: 5,   // kolom E (KODEOUTLET)
    rayonColumn: 32  // kolom AF (RAYON)
  },
  monitoring: {
    // Monitoring Loyalti — sumber baru (gid 1655065432).
    // Header di baris 5. Kolom yang dipakai:
    //   A–B  : KODE SALES, NAMA SALES
    //   G–AE : AREA, KODEOUTLET, NAMA OUTLET, STATUS, TARGET, KELAS, Real, %,
    //          P1–P5 (Target/Real/%), SO DO H+1, SO DO H+0
    ssId: "1N0AB8WHFEOSVlwlaRpwljucGOrBXDGSxnjLjS1s6xgI",
    gid: "1655065432",
    headerRow: 5,
    columnRanges: [
      { start: 1, end: 2 },   // A–B  (KODE SALES, NAMA SALES)
      { start: 7, end: 31 }   // G–AE (AREA s/d SO DO H+0)
    ],
    skipBlankFirstColumn: true, // buang baris subheader (Target/Real/%) & baris tanpa sales
    // Hanya area berikut yang ditampilkan; pembacaan dibatasi ke baris area ini
    // (kolom G = AREA) supaya tidak perlu memuat seluruh 31 ribu baris.
    rowFilterColumn: 7,
    rowFilterValues: ["LUBUK PAKAM", "MEDAN TIMUR", "MEDAN SELATAN", "MEDAN UTARA"],
    planMode: "all",
    planThreshold: 15
  },
  loginSalesman: {
    // Monitoring Login Salesman — header baris 2.
    // Kolom A–AK: DEPO, KD_SLS, NAMA_SLS, PASWORD, DIVISI, TOTAL LOGIN,
    // lalu jam login harian 1-Dec s/d 31-Dec.
    ssId: "1WuZDbU_gUS-PhS-H_A1iIXEeFqEnQYeT56DiinZQa8Q",
    gid: "806111467",
    headerRow: 2,
    startColumn: 1,  // kolom A
    endColumn: 37,   // kolom AK
    planMode: "all",
    planThreshold: 15
  }
};

var LOYALTI_REPORT_HEADERS = [
  "AREA",
  "KODE TOKO",
  "NAMA TOKO",
  "STATUS",
  "TARGET",
  "KELAS",
  "PLAN (JT)",
  "REALISASI (JT)",
  "PENCAPAIAN (%)",
  "DEPO",
  "KODE SALES",
  "NAMA SALES",
  "NAMA ASS",
  "VOUCHER",
  "KETERANGAN",
  "WFR2K",
  "WFR1K",
  "NEXTAR 2K",
  "NEXTAR CHOCOPIE",
  "AHH 500",
  "SIIP 1K",
  "SIIP2K",
  "PASTA 500"
];

/* ==========================================================================
   VALIDASI PLAN LOYALTI 15JT UP/DOWN (alur: Salesman input -> Pending -> ASS validasi)
   --------------------------------------------------------------------------
   - Salesman menyimpan input Plan UP/DOWN: data masuk ke sheet staging
     "PENDING PLAN LOYALTI" (di spreadsheet loyalti yang sama) dengan status
     MENUNGGU VALIDASI, BELUM masuk ke sheet Plan UP/DOWN.
   - ASS / Manager menekan "Validasi": data pending diterapkan ke sheet
     Plan UP/DOWN (dan KONSEP ditulis ulang untuk UP), lalu status menjadi
     TERVALIDASI. Tombol "Tolak" menandai status DITOLAK.
   - Input oleh ASS / Manager tetap langsung disimpan ke sheet Plan.
   ========================================================================== */
var LOYALTI_PENDING_SHEET_NAME = "PENDING PLAN LOYALTI";
var LOYALTI_PENDING_HEADERS = [
  "BATCH ID", "WAKTU INPUT", "TANGGAL", "JENIS", "SHEET ROW",
  "KODE TOKO", "NAMA TOKO", "AREA", "KODE SALES", "NAMA SALES",
  "KODE ASS", "NAMA ASS", "PLAN", "REAL", "VOUCHER", "KETERANGAN",
  "WFR2K", "WFR1K", "NEXTAR 2K", "NEXTAR CHOCOPIE", "AHH 500",
  "SIIP 1K", "SIIP2K", "PASTA 500",
  "STATUS", "DIVALIDASI OLEH", "WAKTU VALIDASI"
];
var LOYALTI_PENDING_STATUS = {
  pending: "MENUNGGU VALIDASI",
  validated: "TERVALIDASI",
  rejected: "DITOLAK"
};

function normalizeLoyaltiHeader_(value) {
  return String(value === undefined || value === null ? "" : value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function findLoyaltiColumnIndex_(headers, candidates) {
  var normalized = [];
  var i, j;

  for (i = 0; i < (headers || []).length; i++) {
    normalized.push(normalizeLoyaltiHeader_(headers[i]));
  }

  for (i = 0; i < candidates.length; i++) {
    var exact = normalizeLoyaltiHeader_(candidates[i]);
    for (j = 0; j < normalized.length; j++) {
      if (normalized[j] === exact) return j;
    }
  }

  for (i = 0; i < candidates.length; i++) {
    var partial = normalizeLoyaltiHeader_(candidates[i]);
    if (!partial) continue;
    for (j = 0; j < normalized.length; j++) {
      if (normalized[j].indexOf(partial) !== -1) return j;
    }
  }

  return -1;
}

function getLoyaltiCell_(cells, index) {
  if (index === undefined || index === null || index < 0) return "";
  var value = cells && cells[index] !== undefined && cells[index] !== null ? cells[index] : "";
  return value;
}

function parseLoyaltiNumber_(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value === "number") return isFinite(value) ? value : 0;

  var str = String(value).trim();
  if (!str) return 0;

  str = str.replace(/[^0-9.,\-]/g, "");
  if (!str) return 0;

  var hasDot = str.indexOf(".") !== -1;
  var hasComma = str.indexOf(",") !== -1;

  if (hasDot && hasComma) {
    // Pemisah yang paling kanan adalah pemisah desimal.
    // Mendukung format Indonesia (26.211.000,00) maupun format 26,211,000.00.
    var lastDotPos = str.lastIndexOf(".");
    var lastCommaPos = str.lastIndexOf(",");
    if (lastCommaPos > lastDotPos) {
      str = str.replace(/\./g, "").replace(/,/g, ".");
    } else {
      str = str.replace(/,/g, "");
    }
  } else if (hasComma) {
    var commaCount = (str.match(/,/g) || []).length;
    str = commaCount > 1 ? str.replace(/,/g, "") : str.replace(/,/g, ".");
  } else if (hasDot) {
    var dotCount = (str.match(/\./g) || []).length;
    if (dotCount > 1) {
      str = str.replace(/\./g, "");
    } else {
      var dotParts = str.split(".");
      if (dotParts[1] && dotParts[1].length === 3 && dotParts[0].length <= 3) {
        str = dotParts[0] + dotParts[1];
      }
    }
  }

  var num = Number(str);
  return isNaN(num) ? 0 : num;
}

function toLoyaltiJuta_(value) {
  var num = parseLoyaltiNumber_(value);
  var abs = Math.abs(num);

  // Nilai bisa tersimpan sebagai rupiah penuh (18.000.000), ribuan (18.000),
  // atau sudah dalam juta (18). Semua dinormalkan ke satuan juta.
  if (abs >= 100000) return num / 1000000;
  if (abs >= 1000) return num / 1000;
  return num;
}

function sliceLoyaltiColumns_(rowValues, source, colOffset) {
  var values = rowValues || [];
  var offset = Math.max(0, Number(colOffset) || 0);
  var ranges = source.columnRanges;

  // Ambil beberapa rentang kolom sekaligus (mis. A-B + G-AE).
  if (ranges && ranges.length) {
    var collected = [];
    for (var i = 0; i < ranges.length; i++) {
      var rangeStart = Math.max(0, Number(ranges[i].start) - 1 - offset);
      var rangeEnd = Math.min(values.length, Number(ranges[i].end) - offset);
      if (rangeEnd > rangeStart) collected = collected.concat(values.slice(rangeStart, rangeEnd));
    }
    return collected;
  }

  var start = source.startColumn ? Math.max(0, Number(source.startColumn) - 1 - offset) : 0;
  var end = source.endColumn ? Math.min(values.length, Number(source.endColumn) - offset) : values.length;
  if (end < start) end = start;
  return values.slice(start, end);
}

function readLoyaltiSource_(source) {
  var sheet = laporanGetSheetByGid_(source.ssId, source.gid);
  var headerIndex = Math.max(0, (Number(source.headerRow) || 1) - 1);

  var lastRow = sheet.getLastRow();
  var maxCol = Math.max(sheet.getLastColumn(), 1);

  // Batasi pembacaan ke rentang kolom yang dipakai saja (mis. M LOYALTY C-H,
  // Plan UP B-W, Monitoring A-B + G-AE) agar tidak memuat seluruh lebar sheet.
  var readStartCol = 1;
  var readEndCol = maxCol;
  var colRanges = source.columnRanges;
  if (colRanges && colRanges.length) {
    var minStart = maxCol + 1;
    var maxEnd = 0;
    for (var ri = 0; ri < colRanges.length; ri++) {
      var rs = Math.max(1, Number(colRanges[ri].start) || 1);
      var re = Math.max(rs, Number(colRanges[ri].end) || rs);
      if (rs < minStart) minStart = rs;
      if (re > maxEnd) maxEnd = re;
    }
    if (minStart <= maxEnd) {
      readStartCol = Math.max(1, Math.min(minStart, maxCol));
      readEndCol = Math.max(readStartCol, Math.min(maxEnd, maxCol));
    }
  } else if (source.startColumn || source.endColumn) {
    var startCol = Math.max(1, Number(source.startColumn) || 1);
    var endCol = Number(source.endColumn) ? Number(source.endColumn) : maxCol;
    readStartCol = Math.max(1, Math.min(startCol, maxCol));
    readEndCol = Math.max(readStartCol, Math.min(endCol, maxCol));
  }
  var readWidth = readEndCol - readStartCol + 1;
  var colOffset = readStartCol - 1;

  // Opsi filter baris (mis. Monitoring Loyalti hanya area tertentu).
  // Bila aktif, hanya kolom filter yang dibaca penuh, lalu baris yang cocok
  // dibaca per segmen - jauh lebih cepat daripada getDataRange() seluruh sheet.
  var filterCol = Number(source.rowFilterColumn) || 0;
  var filterVals = source.rowFilterValues || null;
  var useFilter = filterCol > 0 && filterVals && filterVals.length;

  var fullData = null;
  if (!useFilter) {
    fullData = lastRow > 0 ? sheet.getRange(1, readStartCol, lastRow, readWidth).getDisplayValues() : [];
  }

  function readRawRow(rowIndex) {
    if (fullData) return fullData[rowIndex] || [];
    if (rowIndex < 0 || rowIndex >= lastRow) return [];
    var rr = sheet.getRange(rowIndex + 1, readStartCol, 1, readWidth).getDisplayValues();
    return rr[0] || [];
  }

  var rawHeaders = readRawRow(headerIndex);
  var headers = sliceLoyaltiColumns_(rawHeaders, source, colOffset);

  // Beberapa sheet punya baris subheader (mis. VOUCHER, WFR2K, ...).
  // Gabungkan: header utama dipakai bila ada; bila kosong / "STOCK" pakai subheader.
  if (source.subHeaderRow) {
    var subIndex = Math.max(0, (Number(source.subHeaderRow) || 2) - 1);
    var subRaw = readRawRow(subIndex);
    var subHeaders = sliceLoyaltiColumns_(subRaw, source, colOffset);
    headers = headers.map(function(header, i) {
      var main = String(header === undefined || header === null ? "" : header).trim();
      var sub = String(subHeaders[i] === undefined || subHeaders[i] === null ? "" : subHeaders[i]).trim();
      var mainUpper = main.toUpperCase();
      if (!main || mainUpper === "STOCK" || mainUpper === "STOK") return sub || main;
      return main;
    });
  }

  var firstDataIndex = headerIndex + 1;
  if (source.dataStartRow) {
    firstDataIndex = Math.max(firstDataIndex, (Number(source.dataStartRow) || 1) - 1);
  }

  var rows = [];
  if (!useFilter) {
    for (var r = firstDataIndex; r < fullData.length; r++) {
      pushLoyaltiRow_(rows, fullData[r], source, r + 1, colOffset);
    }
    return { headers: headers, rows: rows };
  }
  if (lastRow <= firstDataIndex) return { headers: headers, rows: rows };

  var rowCount = lastRow - firstDataIndex;
  var filterData = sheet.getRange(firstDataIndex + 1, filterCol, rowCount, 1).getDisplayValues();
  var allowed = {};
  filterVals.forEach(function(v) {
    allowed[String(v === undefined || v === null ? "" : v).trim().toUpperCase().replace(/\s+/g, " ")] = true;
  });

  // Kumpulkan baris yang cocok menjadi segmen berurutan.
  var segments = [];
  var currentSeg = null;
  for (var i = 0; i < rowCount; i++) {
    var fv = String(filterData[i][0] === undefined || filterData[i][0] === null ? "" : filterData[i][0]).trim().toUpperCase().replace(/\s+/g, " ");
    if (!allowed[fv]) {
      currentSeg = null;
      continue;
    }
    var rowIndex = firstDataIndex + i;
    if (currentSeg && currentSeg.start + currentSeg.len === rowIndex) {
      currentSeg.len++;
    } else {
      currentSeg = { start: rowIndex, len: 1 };
      segments.push(currentSeg);
    }
  }

  for (var s = 0; s < segments.length; s++) {
    var seg = segments[s];
    var block = sheet.getRange(seg.start + 1, readStartCol, seg.len, readWidth).getDisplayValues();
    for (var b = 0; b < block.length; b++) {
      pushLoyaltiRow_(rows, block[b], source, seg.start + b + 1, colOffset);
    }
  }

  return { headers: headers, rows: rows };
}

function pushLoyaltiRow_(rows, rawRow, source, sheetRow, colOffset) {
  var sliced = sliceLoyaltiColumns_(rawRow, source, colOffset);
  var hasData = sliced.some(function(cell) {
    return String(cell === undefined || cell === null ? "" : cell).trim() !== "";
  });
  if (hasData) {
    rows.push({ sheetRow: sheetRow, cells: sliced });
  }
}

/**
 * Hari & rayon untuk hari ini (zona waktu GMT+7 / WIB).
 * Pemetaan: Senin=R01, Selasa=R02, Rabu=R03, Kamis=R04, Jumat=R05, Sabtu=R06.
 * Minggu tidak memiliki rayon (rayon = "").
 */
function getLoyaltiRayonHariIni_() {
  var namaHari = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
  var day;
  try {
    // Apps Script: "u" = 1 (Senin) ... 7 (Minggu)
    var iso = Number(Utilities.formatDate(new Date(), "GMT+7", "u"));
    day = iso === 7 ? 0 : iso;
  } catch (e) {
    day = new Date().getDay();
  }
  var rayon = (day >= 1 && day <= 6) ? ("R0" + day) : "";
  return { day: day, nama: namaHari[day], rayon: rayon };
}

var LOYALTI_LAST_ACTIVE_DATE_PROP = "LOYALTI_LAST_ACTIVE_DATE";
var _loyaltiDailyResetDoneFor = "";

// Jeda reset otomatis: pada rentang tanggal ini (inklusif, WIB) reset tidak dijalankan.
// Mulai tanggal setelah `end` (21 Des 2026) reset otomatis aktif kembali.
var LOYALTI_DAILY_RESET_PAUSE = {
  start: "2026-12-17",
  end: "2026-12-20"
};

/** true bila reset otomatis dijedakan pada tanggal todayKey (yyyy-MM-dd). */
function isLoyaltiDailyResetPaused_(todayKey) {
  var cfg = LOYALTI_DAILY_RESET_PAUSE;
  if (!cfg || !cfg.start || !cfg.end) return false;
  var key = String(todayKey || "");
  return key >= String(cfg.start) && key <= String(cfg.end);
}

/** Tanggal hari ini (WIB) format yyyy-MM-dd. */
function getLoyaltiTodayKey_() {
  try {
    return Utilities.formatDate(new Date(), "GMT+7", "yyyy-MM-dd");
  } catch (e) {
    var d = new Date();
    var y = d.getFullYear();
    var m = ("0" + (d.getMonth() + 1)).slice(-2);
    var day = ("0" + d.getDate()).slice(-2);
    return y + "-" + m + "-" + day;
  }
}

/**
 * Kosongkan kolom input (PLAN, REAL, KETERANGAN, Stok) pada baris toko
 * (baris yang KODE SALES & KODE OUTLET-nya terisi). Baris ringkasan/formula
 * di bawah daftar toko tidak disentuh; kolom rumus VOUCHER/TOTAL/% tidak disentuh.
 */
function clearLoyaltiInputColumns_(config, columnRanges) {
  var sheet = laporanGetSheetByGid_(config.ssId, config.gid);
  var firstRow = Number(config.dataStartRow) || ((Number(config.headerRow) || 1) + 1);
  var lastRow = sheet.getLastRow();
  if (lastRow < firstRow) return 0;

  var count = lastRow - firstRow + 1;
  var kodeSalesVals = sheet.getRange(firstRow, 2, count, 1).getDisplayValues(); // B KODE SALES
  var kodeOutletVals = sheet.getRange(firstRow, 6, count, 1).getDisplayValues(); // F KODE OUTLET
  var flags = [];
  var totalStores = 0;
  for (var i = 0; i < count; i++) {
    var ks = String(kodeSalesVals[i][0] === undefined || kodeSalesVals[i][0] === null ? "" : kodeSalesVals[i][0]).trim();
    var ko = String(kodeOutletVals[i][0] === undefined || kodeOutletVals[i][0] === null ? "" : kodeOutletVals[i][0]).trim();
    var isStore = ks !== "" && ko !== "";
    flags.push(isStore);
    if (isStore) totalStores++;
  }

  // Kelompokkan baris toko menjadi segmen berurutan agar clearContent hemat panggilan.
  var segments = [];
  var segStart = -1;
  for (var r = 0; r <= count; r++) {
    var active = r < count && flags[r];
    if (active && segStart < 0) segStart = r;
    if (!active && segStart >= 0) {
      segments.push({ start: firstRow + segStart, length: r - segStart });
      segStart = -1;
    }
  }

  for (var s = 0; s < segments.length; s++) {
    for (var k = 0; k < columnRanges.length; k++) {
      var startCol = columnRanges[k][0];
      var endCol = columnRanges[k][1];
      var range = sheet.getRange(segments[s].start, startCol, segments[s].length, endCol - startCol + 1);
      var formulas = [];
      if (typeof range.getFormulas === "function") {
        formulas = range.getFormulas() || [];
      }
      var hasFormula = false;
      var fi, fj;
      for (fi = 0; fi < formulas.length; fi++) {
        for (fj = 0; fj < (formulas[fi] || []).length; fj++) {
          if (String(formulas[fi][fj] === undefined || formulas[fi][fj] === null ? "" : formulas[fi][fj]).trim() !== "") {
            hasFormula = true;
            break;
          }
        }
        if (hasFormula) break;
      }
      if (!hasFormula) {
        range.clearContent();
      } else {
        // Pertahankan sel yang berisi rumus; kosongkan hanya sel input biasa.
        var outValues = [];
        for (fi = 0; fi < segments[s].length; fi++) {
          var outRow = [];
          for (fj = 0; fj < (endCol - startCol + 1); fj++) {
            var f = formulas[fi] && formulas[fi][fj] !== undefined && formulas[fi][fj] !== null ? String(formulas[fi][fj]).trim() : "";
            outRow.push(f !== "" ? f : "");
          }
          outValues.push(outRow);
        }
        range.setValues(outValues);
      }
    }
  }
  return totalStores;
}

/** Kosongkan input Plan UP & Plan DOWN, lalu tulis ulang KONSEP (menjadi kosong). */
function resetLoyaltiPlanInputsForToday_() {
  var result = { planUpStores: 0, planDownStores: 0, konsepRowCount: 0 };
  var upCfg = LOYALTI_DATA_SOURCES.planUp;
  var downCfg = LOYALTI_DATA_SOURCES.planDown;

  // Plan UP: J:K (PLAN, REAL), O (KETERANGAN), P:W (Stok). L/M/N rumus dibiarkan.
  result.planUpStores = clearLoyaltiInputColumns_(upCfg, [[10, 11], [15, 15], [16, 23]]);
  // Plan DOWN: J:K (PLAN, REAL), O (KETERANGAN). L/M/N rumus dibiarkan.
  result.planDownStores = clearLoyaltiInputColumns_(downCfg, [[10, 11], [15, 15]]);

  try {
    if (typeof SpreadsheetApp.flush === "function") SpreadsheetApp.flush();
  } catch (flushErr) {}

  // KONSEP diisi ulang dari Plan UP (sekarang kosong -> data KONSEP ikut kosong).
  if (upCfg && upCfg.mirror) {
    try {
      var mirrorResult = rebuildLoyaltiKonsepFromPlanUp_(upCfg.mirror);
      if (mirrorResult && mirrorResult.success) result.konsepRowCount = mirrorResult.rowCount || 0;
    } catch (mirrorErr) {}
  }
  laporanInvalidateDataCaches_(["loyalti", "analisa"]);
  return result;
}

/**
 * Cek pergantian hari (WIB). Saat tanggal berubah, semua input Plan UP & Plan DOWN
 * dikosongkan otomatis (sekali per hari). Pemanggilan pertama setelah fitur ini
 * dipasang hanya mencatat tanggal (tidak menghapus data hari itu).
 */
function ensureLoyaltiDailyReset_() {
  var today = getLoyaltiTodayKey_();
  if (_loyaltiDailyResetDoneFor === today) {
    return { success: true, date: today, reset: false, skipped: true };
  }

  var props = null;
  try { props = PropertiesService.getScriptProperties(); } catch (e) { props = null; }
  var lastDate = "";
  if (props) {
    try { lastDate = String(props.getProperty(LOYALTI_LAST_ACTIVE_DATE_PROP) || ""); } catch (e2) { lastDate = ""; }
  }

  // Rentang jeda (17–20 Des 2026): tidak mengosongkan data, tetapi tanggal tetap dicatat
  // agar saat jeda berakhir (21 Des) reset berjalan normal pada pergantian hari.
  if (isLoyaltiDailyResetPaused_(today)) {
    if (props) {
      try { props.setProperty(LOYALTI_LAST_ACTIVE_DATE_PROP, today); } catch (ePause) {}
    }
    _loyaltiDailyResetDoneFor = today;
    return { success: true, date: today, reset: false, paused: true, pauseUntil: LOYALTI_DAILY_RESET_PAUSE.end };
  }

  if (!lastDate) {
    // Inisialisasi pertama kali: jangan hapus data yang sudah terisi hari ini.
    if (props) {
      try { props.setProperty(LOYALTI_LAST_ACTIVE_DATE_PROP, today); } catch (e3) {}
    }
    _loyaltiDailyResetDoneFor = today;
    return { success: true, date: today, reset: false, initialized: true };
  }

  if (lastDate === today) {
    _loyaltiDailyResetDoneFor = today;
    return { success: true, date: today, reset: false };
  }

  var resetInfo = resetLoyaltiPlanInputsForToday_();
  if (props) {
    try { props.setProperty(LOYALTI_LAST_ACTIVE_DATE_PROP, today); } catch (e4) {}
  }
  _loyaltiDailyResetDoneFor = today;
  return {
    success: true,
    date: today,
    previousDate: lastDate,
    reset: true,
    planUpStores: resetInfo.planUpStores,
    planDownStores: resetInfo.planDownStores,
    konsepRowCount: resetInfo.konsepRowCount
  };
}

/**
 * Baca pemetaan KODE OUTLET (kolom E) -> RAYON (kolom AF) dari sheet TARGET LOYALTY F.
 * Hanya membaca 2 kolom mulai baris data agar ringan.
 */
function getLoyaltiRayonMap_() {
  var config = LOYALTI_DATA_SOURCES.rayonDown;
  if (!config || !config.ssId || !config.gid) return null;
  var cacheKey = laporanCacheKey_("rayon", "map");
  var cached = laporanCacheGet_(cacheKey);
  if (cached && typeof cached === "object") return cached;

  var sheet = laporanGetSheetByGid_(config.ssId, config.gid);
  var firstRow = Number(config.dataStartRow) || 5;
  var lastRow = sheet.getLastRow();
  if (lastRow < firstRow) return {};

  var kodeCol = Number(config.kodeColumn) || 5;
  var rayonCol = Number(config.rayonColumn) || 32;
  var rowCount = lastRow - firstRow + 1;
  var kodeValues = sheet.getRange(firstRow, kodeCol, rowCount, 1).getDisplayValues();
  var rayonValues = sheet.getRange(firstRow, rayonCol, rowCount, 1).getDisplayValues();

  var map = {};
  for (var i = 0; i < rowCount; i++) {
    var kode = String(kodeValues[i][0] === undefined || kodeValues[i][0] === null ? "" : kodeValues[i][0]).trim().toUpperCase();
    var rayon = String(rayonValues[i][0] === undefined || rayonValues[i][0] === null ? "" : rayonValues[i][0]).trim().toUpperCase();
    if (!kode || !rayon) continue;
    if (rayon.indexOf("R") !== 0) continue; // lewati baris header / teks lain
    map[kode] = rayon;
  }
  cacheKey = laporanCacheKey_("rayon", "map");
  laporanCachePut_(cacheKey, map, LAPORAN_RAYON_CACHE_TTL_SECONDS);
  return map;
}

function buildLoyaltiMergedRecord_(storeCells, storeCols, planCells, planCols) {
  var area = String(getLoyaltiCell_(storeCells, storeCols.area)).trim();
  var kodeStore = String(getLoyaltiCell_(storeCells, storeCols.kodeToko)).trim();
  var namaStore = String(getLoyaltiCell_(storeCells, storeCols.namaToko)).trim();
  var status = String(getLoyaltiCell_(storeCells, storeCols.status)).trim();
  var targetRaw = getLoyaltiCell_(storeCells, storeCols.target);
  var kelas = String(getLoyaltiCell_(storeCells, storeCols.kelas)).trim();

  var kodePlan = String(getLoyaltiCell_(planCells, planCols.kodeToko)).trim();
  var namaPlan = String(getLoyaltiCell_(planCells, planCols.namaToko)).trim();
  var depo = String(getLoyaltiCell_(planCells, planCols.depo)).trim();
  var kodeSales = String(getLoyaltiCell_(planCells, planCols.kodeSales)).trim();
  var namaSales = String(getLoyaltiCell_(planCells, planCols.namaSales)).trim();
  var namaAss = String(getLoyaltiCell_(planCells, planCols.namaAss)).trim();
  var voucher = String(getLoyaltiCell_(planCells, planCols.voucher)).trim();
  var keterangan = String(getLoyaltiCell_(planCells, planCols.keterangan)).trim();

  // Kategori Stok Toko (kolom P–W).
  var stok = {
    wfr2k: String(getLoyaltiCell_(planCells, planCols.wfr2k)).trim(),
    wfr1k: String(getLoyaltiCell_(planCells, planCols.wfr1k)).trim(),
    nextar2k: String(getLoyaltiCell_(planCells, planCols.nextar2k)).trim(),
    nextarChocopie: String(getLoyaltiCell_(planCells, planCols.nextarChocopie)).trim(),
    ahh500: String(getLoyaltiCell_(planCells, planCols.ahh500)).trim(),
    siip1k: String(getLoyaltiCell_(planCells, planCols.siip1k)).trim(),
    siip2k: String(getLoyaltiCell_(planCells, planCols.siip2k)).trim(),
    pasta500: String(getLoyaltiCell_(planCells, planCols.pasta500)).trim()
  };

  var planJuta = toLoyaltiJuta_(getLoyaltiCell_(planCells, planCols.plan));
  var realJuta = toLoyaltiJuta_(getLoyaltiCell_(planCells, planCols.realisasi));
  var achievement = planJuta > 0 ? (realJuta / planJuta) * 100 : 0;

  return {
    planJuta: planJuta,
    realJuta: realJuta,
    targetJuta: toLoyaltiJuta_(targetRaw),
    cells: [
      area || depo,
      kodeStore || kodePlan,
      namaStore || namaPlan,
      status,
      targetRaw,
      kelas,
      planJuta > 0 ? Math.round(planJuta * 100) / 100 : "",
      realJuta > 0 ? Math.round(realJuta * 100) / 100 : "",
      planJuta > 0 ? Math.round(achievement * 100) / 100 : "",
      depo,
      kodeSales,
      namaSales,
      namaAss,
      voucher,
      keterangan,
      stok.wfr2k,
      stok.wfr1k,
      stok.nextar2k,
      stok.nextarChocopie,
      stok.ahh500,
      stok.siip1k,
      stok.siip2k,
      stok.pasta500
    ]
  };
}

function getLoyaltiMergedReport_(config) {
  var planSource = readLoyaltiSource_({
    ssId: config.ssId,
    gid: config.gid,
    headerRow: config.headerRow,
    startColumn: config.startColumn,
    endColumn: config.endColumn
  });
  var storeSource = readLoyaltiSource_(config.storeList);

  var planCols = {
    depo: findLoyaltiColumnIndex_(planSource.headers, ["DEPO"]),
    kodeSales: findLoyaltiColumnIndex_(planSource.headers, ["KODESALESMAN", "KODESALES"]),
    namaSales: findLoyaltiColumnIndex_(planSource.headers, ["NAMASALESMAN", "NAMASALES"]),
    namaAss: findLoyaltiColumnIndex_(planSource.headers, ["NAMAASS"]),
    kodeToko: findLoyaltiColumnIndex_(planSource.headers, ["KODETOKO", "KODEOUTLET"]),
    namaToko: findLoyaltiColumnIndex_(planSource.headers, ["NAMATOKO", "NAMAOUTLET"]),
    plan: findLoyaltiColumnIndex_(planSource.headers, ["PLAN"]),
    realisasi: findLoyaltiColumnIndex_(planSource.headers, ["REALISASI"]),
    voucher: findLoyaltiColumnIndex_(planSource.headers, ["VOUCHER"]),
    keterangan: findLoyaltiColumnIndex_(planSource.headers, ["KETERANGAN"]),
    wfr2k: findLoyaltiColumnIndex_(planSource.headers, ["WFR2K"]),
    wfr1k: findLoyaltiColumnIndex_(planSource.headers, ["WFR1K"]),
    nextar2k: findLoyaltiColumnIndex_(planSource.headers, ["NEXTAR2K"]),
    nextarChocopie: findLoyaltiColumnIndex_(planSource.headers, ["NEXTARCHARCOPIE", "NEXTARCHOCOPIE", "CHOCOPIE"]),
    ahh500: findLoyaltiColumnIndex_(planSource.headers, ["AHH500"]),
    siip1k: findLoyaltiColumnIndex_(planSource.headers, ["SIIP1K"]),
    siip2k: findLoyaltiColumnIndex_(planSource.headers, ["SIIP2K"]),
    pasta500: findLoyaltiColumnIndex_(planSource.headers, ["PASTA500"])
  };

  var storeCols = {
    area: findLoyaltiColumnIndex_(storeSource.headers, ["AREA"]),
    kodeToko: findLoyaltiColumnIndex_(storeSource.headers, ["KODEOUTLET", "KODETOKO"]),
    namaToko: findLoyaltiColumnIndex_(storeSource.headers, ["NAMAOUTLET", "NAMATOKO"]),
    status: findLoyaltiColumnIndex_(storeSource.headers, ["STATUS"]),
    target: findLoyaltiColumnIndex_(storeSource.headers, ["TARGET"]),
    kelas: findLoyaltiColumnIndex_(storeSource.headers, ["KELAS"])
  };

  var planMap = {};
  var planOrder = [];

  if (planCols.kodeToko >= 0) {
    planSource.rows.forEach(function(row) {
      var kode = String(getLoyaltiCell_(row.cells, planCols.kodeToko)).trim().toUpperCase();
      if (!kode) return;
      if (!planMap[kode]) {
        planMap[kode] = row;
        planOrder.push(kode);
      }
    });
  }

  var records = [];
  var usedPlan = {};

  storeSource.rows.forEach(function(storeRow) {
    var kode = String(getLoyaltiCell_(storeRow.cells, storeCols.kodeToko)).trim().toUpperCase();
    var planRow = kode ? planMap[kode] : null;
    if (planRow) usedPlan[kode] = true;
    records.push(buildLoyaltiMergedRecord_(
      storeRow.cells,
      storeCols,
      planRow ? planRow.cells : [],
      planCols
    ));
  });

  // Toko yang ada di sheet plan tetapi belum ada di daftar toko tetap ditampilkan.
  planOrder.forEach(function(kode) {
    if (usedPlan[kode]) return;
    records.push(buildLoyaltiMergedRecord_([], storeCols, planMap[kode].cells, planCols));
  });

  var threshold = Number(config.planThreshold) || 15;
  var mode = String(config.planMode || "all");

  var filtered = records.filter(function(record) {
    if (mode === "up") return record.planJuta >= threshold;
    if (mode === "down") return record.planJuta < threshold;
    return true;
  });

  var totalPlan = 0;
  var totalReal = 0;
  var totalTarget = 0;
  var plannedCount = 0;
  var upCount = 0;
  var downCount = 0;

  filtered.forEach(function(record) {
    totalPlan += record.planJuta;
    totalReal += record.realJuta;
    totalTarget += record.targetJuta;
    if (record.planJuta > 0) plannedCount++;
    if (record.planJuta >= threshold) upCount++;
    else downCount++;
  });

  return {
    success: true,
    configured: true,
    mode: mode,
    headers: LOYALTI_REPORT_HEADERS.slice(),
    rows: filtered.map(function(record) {
      return { sheetRow: 0, cells: record.cells };
    }),
    summary: {
      totalStores: filtered.length,
      plannedStores: plannedCount,
      upStores: upCount,
      downStores: downCount,
      totalPlan: Math.round(totalPlan * 100) / 100,
      totalReal: Math.round(totalReal * 100) / 100,
      totalTarget: Math.round(totalTarget * 100) / 100,
      achievement: totalPlan > 0 ? Math.round((totalReal / totalPlan) * 10000) / 100 : 0
    },
    lastUpdate: Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy HH:mm:ss")
  };
}

function buildLoyaltiSummary_(headers, rows, config) {
  var planIdx = findLoyaltiColumnIndex_(headers, ["PLAN"]);
  var realIdx = findLoyaltiColumnIndex_(headers, ["REALISASI", "REAL"]);
  var targetIdx = findLoyaltiColumnIndex_(headers, ["TARGET"]);
  var threshold = Number(config && config.planThreshold) || 15;

  var totalPlan = 0;
  var totalReal = 0;
  var totalTarget = 0;
  var plannedCount = 0;
  var upCount = 0;
  var downCount = 0;

  (rows || []).forEach(function(row) {
    var cells = row && row.cells ? row.cells : [];
    var planJuta = toLoyaltiJuta_(getLoyaltiCell_(cells, planIdx));
    var realJuta = toLoyaltiJuta_(getLoyaltiCell_(cells, realIdx));
    var targetJuta = toLoyaltiJuta_(getLoyaltiCell_(cells, targetIdx));

    totalPlan += planJuta;
    totalReal += realJuta;
    totalTarget += targetJuta;
    if (planJuta > 0) plannedCount++;
    if (planJuta >= threshold) upCount++;
    else downCount++;
  });

  return {
    totalStores: (rows || []).length,
    plannedStores: plannedCount,
    upStores: upCount,
    downStores: downCount,
    totalPlan: Math.round(totalPlan * 100) / 100,
    totalReal: Math.round(totalReal * 100) / 100,
    totalTarget: Math.round(totalTarget * 100) / 100,
    achievement: totalPlan > 0 ? Math.round((totalReal / totalPlan) * 10000) / 100 : 0
  };
}

function getLoyaltiReportData(reportType, forceRefresh) {
  var key = String(reportType || "").trim();
  var config = LOYALTI_DATA_SOURCES[key];
  if (!config) {
    return {
      success: false,
      configured: false,
      headers: [],
      rows: [],
      message: "Jenis laporan loyalti tidak dikenal."
    };
  }

  // Reset otomatis dicek lebih dulu (murah) agar cache tidak pernah
  // mengembalikan data sebelum reset harian.
  try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}
  try { ensureLoyaltiPendingCleanup_(); } catch (cleanupErr) {}

  var cacheSuffix = "report_" + key + "_" + getLoyaltiTodayKey_();
  var cacheKey = laporanCacheKey_("loyalti", cacheSuffix);
  if (!forceRefresh) {
    var cached = laporanCacheGet_(cacheKey);
    if (cached && cached.success) return cached;
  }

  var result = getLoyaltiReportDataUncached_(key);
  if (result && result.success) {
    cacheKey = laporanCacheKey_("loyalti", cacheSuffix);
    laporanCachePut_(cacheKey, result, LAPORAN_CACHE_TTL_SECONDS);
  }
  return result;
}

function getLoyaltiReportDataUncached_(reportType) {
  try {
    var key = String(reportType || "").trim();
    var config = LOYALTI_DATA_SOURCES[key];

    if (!config) {
      return {
        success: false,
        configured: false,
        headers: [],
        rows: [],
        message: "Jenis laporan loyalti tidak dikenal."
      };
    }

    // Reset otomatis input Plan UP/DOWN bila tanggal (WIB) sudah berganti.
    try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}

    // Sumber dikosongkan sementara (mis. menunggu link Google Sheet baru).
    if (config.empty) {
      return {
        success: true,
        configured: true,
        mode: String(config.planMode || "all"),
        headers: [],
        rows: [],
        summary: {
          totalStores: 0,
          plannedStores: 0,
          upStores: 0,
          downStores: 0,
          totalPlan: 0,
          totalReal: 0,
          totalTarget: 0,
          achievement: 0
        },
        lastUpdate: Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy HH:mm:ss")
      };
    }

    if (!config.ssId || !config.gid) {
      return {
        success: true,
        configured: false,
        headers: [],
        rows: [],
        lastUpdate: "",
        message: "Sumber data loyalti belum dikonfigurasi."
      };
    }

    if (config.storeList && config.storeList.ssId && config.storeList.gid) {
      var mergedResult = getLoyaltiMergedReport_(config);
      if (mergedResult && mergedResult.success && (key === "planUp" || key === "planDown")) {
        mergedResult.pending = getLoyaltiPendingData_(key === "planUp" ? "UP" : "DOWN");
      }
      return mergedResult;
    }

    var source = readLoyaltiSource_({
      ssId: config.ssId,
      gid: config.gid,
      headerRow: config.headerRow,
      subHeaderRow: config.subHeaderRow,
      dataStartRow: config.dataStartRow,
      startColumn: config.startColumn,
      endColumn: config.endColumn,
      columnRanges: config.columnRanges,
      rowFilterColumn: config.rowFilterColumn,
      rowFilterValues: config.rowFilterValues
    });

    // Buang baris tanpa isi pada kolom pertama (mis. baris rumus kosong).
    if (config.skipBlankFirstColumn) {
      source.rows = source.rows.filter(function(row) {
        var first = row && row.cells ? row.cells[0] : "";
        return String(first === undefined || first === null ? "" : first).trim() !== "";
      });
    }

    // Plan Down: tampilkan hanya toko yang RAYON-nya sesuai hari ini.
    var rayonInfo = null;
    if (config.filterRayonHariIni) {
      var hariIni = getLoyaltiRayonHariIni_();
      rayonInfo = {
        hari: hariIni.nama,
        rayon: hariIni.rayon,
        totalSebelumFilter: source.rows.length,
        totalSesudahFilter: source.rows.length,
        terfilter: false
      };
      if (hariIni.rayon) {
        try {
          var rayonMap = getLoyaltiRayonMap_();
          var outletIdx = findLoyaltiColumnIndex_(source.headers, ["KODE OUTLET", "KODEOUTLET", "KD OUTLET", "KODE TOKO"]);
          if (rayonMap && outletIdx >= 0) {
            var targetRayon = hariIni.rayon.toUpperCase();
            source.rows = source.rows.filter(function(row) {
              var cells = row && row.cells ? row.cells : [];
              var kode = String(getLoyaltiCell_(cells, outletIdx)).trim().toUpperCase();
              var rayon = kode && rayonMap[kode] ? String(rayonMap[kode]).toUpperCase() : "";
              return rayon === targetRayon;
            });
            rayonInfo.terfilter = true;
            rayonInfo.totalSesudahFilter = source.rows.length;
          }
        } catch (rayonErr) {
          rayonInfo.error = rayonErr.message;
        }
      }
    }

    var result = {
      success: true,
      configured: true,
      mode: String(config.planMode || "all"),
      headers: source.headers,
      rows: source.rows,
      summary: buildLoyaltiSummary_(source.headers, source.rows, config),
      lastUpdate: Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy HH:mm:ss")
    };
    if (rayonInfo) result.rayonInfo = rayonInfo;
    if (key === "planUp" || key === "planDown") {
      result.pending = getLoyaltiPendingData_(key === "planUp" ? "UP" : "DOWN");
    }
    return result;
  } catch (err) {
    return {
      success: false,
      configured: false,
      headers: [],
      rows: [],
      message: "Gagal membaca data loyalti: " + err.message
    };
  }
}

/* ==========================================================================
   ANALISA LAPORAN HARIAN
   --------------------------------------------------------------------------
   Menggabungkan data:
   - Laporan Salesman (sheet utama, hanya tervalidasi) per tanggal analisa.
     Total EC & Omset utama hanya dihitung dari baris brand KSNI
     (EC KSNI & Omset KSNI); rekap per brand tetap memuat semua brand.
   - Pending Laporan Salesman (status MENUNGGU VALIDASI) per tanggal analisa
   - Plan Loyalti 15jt UP (gid 218046208) & DOWN (gid 214133200) per toko/sales
     (perbandingan loyalti = PLAN vs REALISASI dari sumber ini)
   - Monitoring Loyalti (gid 1655065432, area terpilih) untuk capaian toko:
     TARGET, REAL, %, kelas, status, SO DO H+0/H+1.

   Fungsi ini hanya mengembalikan data agregat; penyaringan cakupan user
   (Manager/ASS), insight, dan action plan disusun di frontend.
   ========================================================================== */
var ANALISA_LOYALTI_THRESHOLD = 15;

function analisaTrim_(value) {
  return String(value === undefined || value === null ? "" : value).trim();
}

function analisaRound_(value, digits) {
  var num = Number(value);
  if (!isFinite(num)) return 0;
  var factor = Math.pow(10, digits === undefined ? 2 : digits);
  return Math.round(num * factor) / factor;
}

function analisaNormName_(value) {
  return String(value === undefined || value === null ? "" : value).toUpperCase().replace(/\s+/g, " ").trim();
}

function analisaToNumber_(value) {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value === "number") return isFinite(value) ? value : 0;
  var num = parseLoyaltiNumber_(value);
  return isFinite(num) ? num : 0;
}

/** TARGET Monitoring Loyalti tersimpan dalam rupiah penuh -> satuan juta. */
function analisaMonitoringTargetJuta_(value) {
  return analisaToNumber_(value) / 1000000;
}

/**
 * REAL Monitoring Loyalti tersimpan dalam rupiah penuh -> satuan juta.
 * Sebagian sel berformat persen (mis. "329985000.00%" = 3.299.850),
 * sehingga nilai yang mengandung "%" dibagi 100 terlebih dahulu.
 */
function analisaMonitoringRealJuta_(value) {
  if (value === undefined || value === null || value === "") return 0;
  var raw = String(value);
  var num = analisaToNumber_(value);
  if (raw.indexOf("%") !== -1) num = num / 100;
  return num / 1000000;
}

/**
 * Baca Monitoring Loyalti (hanya area yang dikonfigurasi, sama seperti
 * halaman Monitoring Loyalti) untuk analisa capaian toko.
 */
function analisaReadMonitoringRows_() {
  var config = LOYALTI_DATA_SOURCES.monitoring;
  if (!config || !config.ssId || !config.gid) {
    return { headers: [], rows: [], readError: "Sumber Monitoring Loyalti belum dikonfigurasi." };
  }
  var source = readLoyaltiSource_({
    ssId: config.ssId,
    gid: config.gid,
    headerRow: config.headerRow,
    subHeaderRow: config.subHeaderRow,
    dataStartRow: config.dataStartRow,
    startColumn: config.startColumn,
    endColumn: config.endColumn,
    columnRanges: config.columnRanges,
    rowFilterColumn: config.rowFilterColumn,
    rowFilterValues: config.rowFilterValues
  });
  if (config.skipBlankFirstColumn) {
    source.rows = (source.rows || []).filter(function(row) {
      var first = row && row.cells ? row.cells[0] : "";
      return analisaTrim_(first) !== "";
    });
  }
  return { headers: source.headers || [], rows: source.rows || [], readError: "" };
}

function analisaPad2_(value) {
  return (Number(value) < 10 ? "0" : "") + Number(value);
}

/**
 * Ubah nilai tanggal (Date / ISO / dd-mm-yyyy / dd-MMM-yyyy / dd/MM/yyyy /
 * dd-MMM tanpa tahun / serial Sheets) menjadi kunci tanggal yyyy-MM-dd.
 * defaultYear dipakai untuk teks tanggal tanpa tahun (mis. "19-Dec").
 */
function analisaDateKeyFromValue_(value, defaultYear) {
  if (value === undefined || value === null || value === "") return "";
  if (Object.prototype.toString.call(value) === "[object Date]") {
    if (isNaN(value.getTime())) return "";
    return value.getFullYear() + "-" + analisaPad2_(value.getMonth() + 1) + "-" + analisaPad2_(value.getDate());
  }
  if (typeof value === "number" && isFinite(value)) {
    if (value > 20000 && value < 80000) {
      var serialDate = new Date(Date.UTC(1899, 11, 30) + Math.round(value) * 86400000);
      return serialDate.getUTCFullYear() + "-" + analisaPad2_(serialDate.getUTCMonth() + 1) + "-" + analisaPad2_(serialDate.getUTCDate());
    }
    return "";
  }

  var str = String(value).trim();
  if (!str) return "";

  var yearNow = Number(defaultYear) || new Date().getFullYear();
  var monthMap = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, mei: 5, jun: 6, jul: 7,
    aug: 8, agu: 8, agt: 8, sep: 9, oct: 10, okt: 10, nov: 11, dec: 12, des: 12
  };

  function buildDateKey(yearVal, monthVal, dayVal) {
    var y = Number(yearVal);
    var mo = Number(monthVal);
    var d = Number(dayVal);
    if (!y || !mo || !d || y < 1900 || y > 9999 || mo < 1 || mo > 12 || d < 1 || d > 31) return "";
    var check = new Date(y, mo - 1, d);
    if (isNaN(check.getTime()) || check.getFullYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== d) return "";
    return y + "-" + analisaPad2_(mo) + "-" + analisaPad2_(d);
  }

  var m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return buildDateKey(m[1], m[2], m[3]);

  m = str.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/);
  if (m) {
    var yNum = Number(m[3]);
    if (yNum < 100) yNum += 2000;
    var first = Number(m[1]);
    var second = Number(m[2]);
    // Format Indonesia dd/mm/yyyy; format US mm/dd/yyyy dikenali saat angka kedua > 12.
    if (first <= 12 && second > 12) return buildDateKey(yNum, first, second);
    return buildDateKey(yNum, second, first);
  }

  m = str.match(/^(\d{1,2})[\s\-\/.]+([A-Za-z]+)[\s\-\/.]+(\d{2,4})/);
  if (m) {
    var monthNum = monthMap[m[2].slice(0, 3).toLowerCase()];
    var yShort = Number(m[3]);
    if (yShort < 100) yShort += 2000;
    if (monthNum) return buildDateKey(yShort, monthNum, m[1]);
  }

  // Tanggal tanpa tahun, mis. "19-Dec" / "19 Des" (tahun mengikuti defaultYear).
  m = str.match(/^(\d{1,2})[\s\-\/.]+([A-Za-z]+)$/);
  if (m) {
    var monthNoYear = monthMap[m[2].slice(0, 3).toLowerCase()];
    if (monthNoYear) return buildDateKey(yearNow, monthNoYear, m[1]);
  }

  m = str.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (m) {
    var monthNum2 = monthMap[m[1].slice(0, 3).toLowerCase()];
    if (monthNum2) return buildDateKey(m[3], monthNum2, m[2]);
  }

  if (/\d{4}/.test(str)) {
    var parsed = parseLaporanTanggalValue_(str);
    if (Object.prototype.toString.call(parsed) === "[object Date]" && !isNaN(parsed.getTime())) {
      return parsed.getFullYear() + "-" + analisaPad2_(parsed.getMonth() + 1) + "-" + analisaPad2_(parsed.getDate());
    }
  }
  return "";
}

function analisaCanonicalAssName_(value) {
  var raw = analisaTrim_(value);
  if (!raw) return "";
  var upper = raw.toUpperCase();
  if (upper === "LAINNYA") return "LAINNYA";
  var keys = Object.keys(LAPORAN_ASSDA_BACKEND);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toUpperCase() === upper) return keys[i];
  }
  return "";
}

/**
 * Baca baris Plan Loyalti 15jt UP/DOWN dengan konfigurasi yang sama seperti
 * halaman Plan Loyalti (termasuk filter rayon hari ini untuk DOWN).
 */
function analisaReadPlanRows_(sourceKey) {
  var config = LOYALTI_DATA_SOURCES[sourceKey];
  if (!config || !config.ssId || !config.gid) {
    return { headers: [], rows: [], rayonInfo: null, readError: "Sumber " + sourceKey + " belum dikonfigurasi." };
  }
  var source = readLoyaltiSource_({
    ssId: config.ssId,
    gid: config.gid,
    headerRow: config.headerRow,
    subHeaderRow: config.subHeaderRow,
    dataStartRow: config.dataStartRow,
    startColumn: config.startColumn,
    endColumn: config.endColumn
  });

  if (config.skipBlankFirstColumn) {
    source.rows = source.rows.filter(function(row) {
      var first = row && row.cells ? row.cells[0] : "";
      return analisaTrim_(first) !== "";
    });
  }

  var rayonInfo = null;
  if (config.filterRayonHariIni) {
    var hariIni = getLoyaltiRayonHariIni_();
    rayonInfo = {
      hari: hariIni.nama,
      rayon: hariIni.rayon || "",
      terfilter: false
    };
    if (hariIni.rayon) {
      try {
        var rayonMap = getLoyaltiRayonMap_();
        var outletIdx = findLoyaltiColumnIndex_(source.headers, ["KODE OUTLET", "KODEOUTLET", "KD OUTLET", "KODE TOKO"]);
        if (rayonMap && outletIdx >= 0) {
          var targetRayon = hariIni.rayon.toUpperCase();
          source.rows = source.rows.filter(function(row) {
            var cells = row && row.cells ? row.cells : [];
            var kode = analisaTrim_(getLoyaltiCell_(cells, outletIdx)).toUpperCase();
            var rayon = kode && rayonMap[kode] ? String(rayonMap[kode]).toUpperCase() : "";
            return rayon === targetRayon;
          });
          rayonInfo.terfilter = true;
        }
      } catch (rayonErr) {
        rayonInfo.error = rayonErr.message;
      }
    }
  }

  return { headers: source.headers || [], rows: source.rows || [], rayonInfo: rayonInfo, readError: "" };
}

function getAnalisaHarianData(filters, forceRefresh) {
  filters = filters || {};
  var todayKey = getLoyaltiTodayKey_();
  var todayYear = Number(todayKey.slice(0, 4)) || new Date().getFullYear();
  var dateKey = analisaDateKeyFromValue_(filters.date, todayYear) || todayKey;

  try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}
  try {
    ensureLaporanPendingCleanup_();
    ensureLoyaltiPendingCleanup_();
  } catch (cleanupErr) {}

  var cacheSuffix = "harian_" + dateKey + "_" + todayKey;
  var cacheKey = laporanCacheKey_("analisa", cacheSuffix);
  if (!forceRefresh) {
    var cached = laporanCacheGet_(cacheKey);
    if (cached && cached.success) return cached;
  }

  var result = getAnalisaHarianDataUncached_(filters, !!forceRefresh);
  if (result && result.success) {
    cacheKey = laporanCacheKey_("analisa", cacheSuffix);
    laporanCachePut_(cacheKey, result, LAPORAN_CACHE_TTL_SECONDS);
  }
  return result;
}

function getAnalisaHarianDataUncached_(filters, forceRefresh) {
  try {
    filters = filters || {};
    var todayKey = getLoyaltiTodayKey_();
    var todayYear = Number(todayKey.slice(0, 4)) || new Date().getFullYear();
    var dateKey = analisaDateKeyFromValue_(filters.date, todayYear) || todayKey;

    // 1) Laporan Salesman utama + pending (staging)
    var raw = getLaporanSalesmanData(!!forceRefresh);
    if (!raw || !raw.success) {
      return { success: false, message: raw && raw.message ? raw.message : "Gagal membaca Laporan Salesman." };
    }

    var entries = [];

    function findEntry(kdSales, namaSales) {
      var kd = analisaTrim_(kdSales).toUpperCase();
      var nm = analisaNormName_(namaSales);
      for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        var ekd = analisaTrim_(e.kdSales).toUpperCase();
        if (kd && ekd && kd === ekd) return e;
        if (nm && e.namaSales && analisaNormName_(e.namaSales) === nm) return e;
      }
      return null;
    }

    function ensureEntry(kdSales, namaSales, depo) {
      var existing = findEntry(kdSales, namaSales);
      if (existing) {
        if (!existing.kdSales && analisaTrim_(kdSales)) existing.kdSales = analisaTrim_(kdSales);
        if (!existing.namaSales && analisaTrim_(namaSales)) existing.namaSales = analisaTrim_(namaSales);
        if (!existing.depo && analisaTrim_(depo)) existing.depo = analisaTrim_(depo);
        return existing;
      }
      var assName = getLaporanAssNameBackend_(kdSales, namaSales);
      var entry = {
        kdSales: analisaTrim_(kdSales),
        namaSales: analisaTrim_(namaSales),
        depo: analisaTrim_(depo),
        kdAss: getLaporanAssKodeBackend_(assName),
        namaAss: assName,
        ass: assName,
        laporanRows: 0,
        ecKsni: 0,
        omsetKsni: 0,
        ecAll: 0,
        omsetAll: 0,
        noo: 0,
        brands: {},
        plan: 0,
        real: 0,
        target: 0,
        planUp: 0,
        realUp: 0,
        planDown: 0,
        realDown: 0,
        stores: 0,
        plannedStores: 0,
        zeroRealStores: 0,
        zeroRealPlan: 0,
        upStores: 0,
        downStores: 0,
        monStores: 0,
        monTarget: 0,
        monReal: 0,
        monAchievedStores: 0,
        monZeroStores: 0,
        pendingRows: 0,
        pendingBatches: 0,
        batchIds: []
      };
      entries.push(entry);
      return entry;
    }

    var availableMap = {};
    var laporanRowCount = 0;
    var laporanEcKsni = 0;
    var laporanOmsetKsni = 0;
    var laporanEcAll = 0;
    var laporanOmsetAll = 0;
    var laporanNoo = 0;

    (raw.rows || []).forEach(function(row) {
      var cells = row && row.cells ? row.cells : [];
      var rowDate = analisaDateKeyFromValue_(cells[8], todayYear);
      if (rowDate) availableMap[rowDate] = true;
      if (rowDate !== dateKey) return;

      var depo = analisaTrim_(cells[0]);
      var kdSales = analisaTrim_(cells[1]);
      var namaSales = analisaTrim_(cells[2]);
      if (!kdSales && !namaSales) return;

      var entry = ensureEntry(kdSales, namaSales, depo);
      var canonAss = analisaCanonicalAssName_(cells[4]);
      if (canonAss) {
        entry.ass = canonAss;
        entry.namaAss = canonAss;
        if (analisaTrim_(cells[3])) entry.kdAss = analisaTrim_(cells[3]);
        else if (!entry.kdAss) entry.kdAss = getLaporanAssKodeBackend_(canonAss);
      }

      var brand = analisaTrim_(cells[5]).toUpperCase() || "LAINNYA";
      var ecVal = analisaToNumber_(cells[6]);
      var omsetVal = analisaToNumber_(cells[7]);

      entry.laporanRows++;
      entry.ecAll += ecVal;
      entry.omsetAll += omsetVal;
      if (brand === "KSNI") {
        entry.ecKsni += ecVal;
        entry.omsetKsni += omsetVal;
      }
      if (brand === "NOO") entry.noo += ecVal;
      if (!entry.brands[brand]) entry.brands[brand] = { ec: 0, omset: 0 };
      entry.brands[brand].ec += ecVal;
      entry.brands[brand].omset += omsetVal;

      laporanRowCount++;
      laporanEcAll += ecVal;
      laporanOmsetAll += omsetVal;
      if (brand === "KSNI") {
        laporanEcKsni += ecVal;
        laporanOmsetKsni += omsetVal;
      }
      if (brand === "NOO") laporanNoo += ecVal;
    });

    var availableDates = Object.keys(availableMap).sort().reverse();

    // Pending validasi ASS (hanya status MENUNGGU VALIDASI pada tanggal analisa)
    var pendingRowsTotal = 0;
    var pendingBatchesMap = {};
    (raw.pending || []).forEach(function(p) {
      if (!p) return;
      var statusUpper = analisaTrim_(p.status).toUpperCase();
      if (statusUpper && statusUpper !== LAPORAN_PENDING_STATUS.pending.toUpperCase()) return;
      var pDate = analisaDateKeyFromValue_(p.tanggal, todayYear) || analisaTrim_(p.tanggal).slice(0, 10);
      if (pDate !== dateKey) return;

      var kdSales = analisaTrim_(p.kdSales);
      var namaSales = analisaTrim_(p.namaSales);
      if (!kdSales && !namaSales) return;

      var entry = ensureEntry(kdSales, namaSales, p.depo);
      var pAss = analisaCanonicalAssName_(p.namaAss);
      if (pAss && entry.ass === "LAINNYA") {
        entry.ass = pAss;
        entry.namaAss = pAss;
        if (!entry.kdAss) entry.kdAss = getLaporanAssKodeBackend_(pAss);
      }
      entry.pendingRows++;
      pendingRowsTotal++;
      var batchId = analisaTrim_(p.batchId);
      if (batchId) {
        if (entry.batchIds.indexOf(batchId) === -1) {
          entry.batchIds.push(batchId);
          entry.pendingBatches++;
        }
        pendingBatchesMap[batchId] = true;
      }
    });

    // 2) Plan Loyalti 15jt UP & DOWN (samakan perilaku reset harian halaman Plan Loyalti)
    try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}
    var segmentInfo = {};
    var priorityStores = [];
    var planStoreMap = {};
    var rayonInfo = null;

    ["planUp", "planDown"].forEach(function(sourceKey) {
      var isUp = sourceKey === "planUp";
      var segment = isUp ? "UP" : "DOWN";
      var seg = {
        segment: segment,
        available: true,
        readError: "",
        stores: 0,
        plannedStores: 0,
        zeroRealStores: 0,
        zeroRealPlan: 0,
        upStores: 0,
        downStores: 0,
        plan: 0,
        real: 0,
        target: 0
      };

      var src;
      try {
        src = analisaReadPlanRows_(sourceKey);
        if (src.readError) {
          seg.available = false;
          seg.readError = src.readError;
        }
      } catch (readErr) {
        src = { headers: [], rows: [], rayonInfo: null };
        seg.available = false;
        seg.readError = readErr.message;
      }
      if (sourceKey === "planDown" && src.rayonInfo) rayonInfo = src.rayonInfo;

      var headers = src.headers || [];
      var cKodeSales = findLoyaltiColumnIndex_(headers, ["KODE SALES", "KODESALES"]);
      var cNamaSales = findLoyaltiColumnIndex_(headers, ["NAMA SALES", "NAMASALES"]);
      var cArea = findLoyaltiColumnIndex_(headers, ["AREA", "DEPO"]);
      var cKodeToko = findLoyaltiColumnIndex_(headers, ["KODE OUTLET", "KODEOUTLET", "KODE TOKO", "KODETOKO"]);
      var cNamaToko = findLoyaltiColumnIndex_(headers, ["NAMA OUTLET", "NAMAOUTLET", "NAMA TOKO", "NAMATOKO", "NAMA STORE"]);
      var cKelas = findLoyaltiColumnIndex_(headers, ["KELAS"]);
      var cTarget = findLoyaltiColumnIndex_(headers, ["TARGET"]);
      var cPlan = findLoyaltiColumnIndex_(headers, ["PLAN"]);
      var cReal = findLoyaltiColumnIndex_(headers, ["REALISASI", "REAL"]);

      (src.rows || []).forEach(function(row) {
        var cells = row && row.cells ? row.cells : [];
        var kdSales = cKodeSales >= 0 ? analisaTrim_(getLoyaltiCell_(cells, cKodeSales)) : "";
        var namaSales = cNamaSales >= 0 ? analisaTrim_(getLoyaltiCell_(cells, cNamaSales)) : "";
        if (!kdSales && !namaSales) return;

        var area = cArea >= 0 ? analisaTrim_(getLoyaltiCell_(cells, cArea)) : "";
        var kodeToko = cKodeToko >= 0 ? analisaTrim_(getLoyaltiCell_(cells, cKodeToko)) : "";
        var namaToko = cNamaToko >= 0 ? analisaTrim_(getLoyaltiCell_(cells, cNamaToko)) : "";
        var kelas = cKelas >= 0 ? analisaTrim_(getLoyaltiCell_(cells, cKelas)) : "";
        var plan = cPlan >= 0 ? toLoyaltiJuta_(getLoyaltiCell_(cells, cPlan)) : 0;
        var real = cReal >= 0 ? toLoyaltiJuta_(getLoyaltiCell_(cells, cReal)) : 0;
        var target = cTarget >= 0 ? toLoyaltiJuta_(getLoyaltiCell_(cells, cTarget)) : 0;
        if (!isFinite(plan) || plan < 0) plan = 0;
        if (!isFinite(real) || real < 0) real = 0;
        if (!isFinite(target) || target < 0) target = 0;

        var entry = ensureEntry(kdSales, namaSales, area);
        entry.plan += plan;
        entry.real += real;
        entry.target += target;
        entry.stores++;
        if (isUp) {
          entry.planUp += plan;
          entry.realUp += real;
        } else {
          entry.planDown += plan;
          entry.realDown += real;
        }
        if (plan > 0) entry.plannedStores++;
        if (plan > 0 && real <= 0) {
          entry.zeroRealStores++;
          entry.zeroRealPlan += plan;
        }
        if (plan >= ANALISA_LOYALTI_THRESHOLD) entry.upStores++;
        else entry.downStores++;

        seg.stores++;
        seg.plan += plan;
        seg.real += real;
        seg.target += target;
        if (plan > 0) seg.plannedStores++;
        if (plan > 0 && real <= 0) {
          seg.zeroRealStores++;
          seg.zeroRealPlan += plan;
        }
        if (plan >= ANALISA_LOYALTI_THRESHOLD) seg.upStores++;
        else seg.downStores++;

        if (plan > 0) {
          var storeEntry = findEntry(kdSales, namaSales);
          var storeRec = {
            kodeToko: kodeToko,
            namaToko: namaToko,
            area: area || (storeEntry ? storeEntry.depo : ""),
            kdSales: (storeEntry && storeEntry.kdSales) ? storeEntry.kdSales : kdSales,
            namaSales: (storeEntry && storeEntry.namaSales) ? storeEntry.namaSales : namaSales,
            ass: storeEntry && storeEntry.ass ? storeEntry.ass : getLaporanAssNameBackend_(kdSales, namaSales),
            kelas: kelas,
            segment: segment,
            plan: analisaRound_(plan),
            real: analisaRound_(real),
            target: analisaRound_(target),
            achievement: plan > 0 ? analisaRound_((real / plan) * 100) : 0
          };
          priorityStores.push(storeRec);

          var storeKey = analisaTrim_(kodeToko).toUpperCase();
          if (storeKey) {
            if (!planStoreMap[storeKey]) {
              planStoreMap[storeKey] = {
                kodeToko: kodeToko,
                namaToko: namaToko,
                area: storeRec.area,
                kdSales: storeRec.kdSales,
                namaSales: storeRec.namaSales,
                ass: storeRec.ass,
                kelas: kelas,
                segment: segment,
                plan: plan,
                real: real,
                target: target
              };
            } else {
              var existingPlan = planStoreMap[storeKey];
              existingPlan.plan += plan;
              existingPlan.real += real;
              existingPlan.target += target;
              if (existingPlan.segment.indexOf(segment) === -1) {
                existingPlan.segment += "+" + segment;
              }
            }
          }
        }
      });

      seg.plan = analisaRound_(seg.plan);
      seg.real = analisaRound_(seg.real);
      seg.target = analisaRound_(seg.target);
      seg.zeroRealPlan = analisaRound_(seg.zeroRealPlan);
      seg.achievement = seg.plan > 0 ? analisaRound_((seg.real / seg.plan) * 100) : 0;
      segmentInfo[sourceKey] = seg;
    });

    var loyaltiTotals = {
      stores: 0,
      plannedStores: 0,
      zeroRealStores: 0,
      zeroRealPlan: 0,
      upStores: 0,
      downStores: 0,
      plan: 0,
      real: 0,
      target: 0,
      achievement: 0
    };
    ["planUp", "planDown"].forEach(function(k) {
      var seg = segmentInfo[k];
      if (!seg) return;
      loyaltiTotals.stores += seg.stores;
      loyaltiTotals.plannedStores += seg.plannedStores;
      loyaltiTotals.zeroRealStores += seg.zeroRealStores;
      loyaltiTotals.zeroRealPlan += seg.zeroRealPlan;
      loyaltiTotals.upStores += seg.upStores;
      loyaltiTotals.downStores += seg.downStores;
      loyaltiTotals.plan += seg.plan;
      loyaltiTotals.real += seg.real;
      loyaltiTotals.target += seg.target;
    });
    loyaltiTotals.plan = analisaRound_(loyaltiTotals.plan);
    loyaltiTotals.real = analisaRound_(loyaltiTotals.real);
    loyaltiTotals.target = analisaRound_(loyaltiTotals.target);
    loyaltiTotals.zeroRealPlan = analisaRound_(loyaltiTotals.zeroRealPlan);
    loyaltiTotals.achievement = loyaltiTotals.plan > 0 ? analisaRound_((loyaltiTotals.real / loyaltiTotals.plan) * 100) : 0;

    // 3) Monitoring Loyalti — capaian toko (TARGET, REAL, %, kelas, status, SO DO)
    var monitoringInfo = {
      available: true,
      readError: "",
      totalStores: 0,
      achievedStores: 0,
      zeroRealStores: 0,
      totalTarget: 0,
      totalReal: 0,
      achievement: 0,
      stores: []
    };
    var monitoringStores = [];
    var monitoringStoreMap = {};
    var monSrc;
    try {
      monSrc = analisaReadMonitoringRows_();
      if (monSrc.readError) {
        monitoringInfo.available = false;
        monitoringInfo.readError = monSrc.readError;
      }
    } catch (monReadErr) {
      monSrc = { headers: [], rows: [], readError: monReadErr.message };
      monitoringInfo.available = false;
      monitoringInfo.readError = monReadErr.message;
    }

    if (monitoringInfo.available) {
      var monHeaders = monSrc.headers || [];
      var mKodeSales = findLoyaltiColumnIndex_(monHeaders, ["KODE SALES", "KODESALES"]);
      var mNamaSales = findLoyaltiColumnIndex_(monHeaders, ["NAMA SALES", "NAMASALES"]);
      var mArea = findLoyaltiColumnIndex_(monHeaders, ["AREA", "DEPO"]);
      var mKodeOutlet = findLoyaltiColumnIndex_(monHeaders, ["KODEOUTLET", "KD OUTLET", "KODE TOKO"]);
      var mNamaOutlet = findLoyaltiColumnIndex_(monHeaders, ["NAMA OUTLET", "NAMA TOKO"]);
      var mStatus = findLoyaltiColumnIndex_(monHeaders, ["STATUS"]);
      var mTarget = findLoyaltiColumnIndex_(monHeaders, ["TARGET"]);
      var mKelas = findLoyaltiColumnIndex_(monHeaders, ["KELAS"]);
      var mReal = findLoyaltiColumnIndex_(monHeaders, ["REAL", "REALISASI"]);
      var mSoDoH0 = findLoyaltiColumnIndex_(monHeaders, ["SO DO H+0", "SODO H+0"]);
      var mSoDoH1 = findLoyaltiColumnIndex_(monHeaders, ["SO DO H+1", "SODO H+1"]);

      var monTargetSum = 0;
      var monRealSum = 0;
      (monSrc.rows || []).forEach(function(row) {
        var cells = row && row.cells ? row.cells : [];
        var kodeOutlet = analisaTrim_(getLoyaltiCell_(cells, mKodeOutlet));
        if (!kodeOutlet) return;

        var kdSales = analisaTrim_(getLoyaltiCell_(cells, mKodeSales));
        var namaSales = analisaTrim_(getLoyaltiCell_(cells, mNamaSales));
        var area = analisaTrim_(getLoyaltiCell_(cells, mArea));
        var namaOutlet = analisaTrim_(getLoyaltiCell_(cells, mNamaOutlet));
        var status = analisaTrim_(getLoyaltiCell_(cells, mStatus));
        var kelas = analisaTrim_(getLoyaltiCell_(cells, mKelas));
        var target = analisaMonitoringTargetJuta_(getLoyaltiCell_(cells, mTarget));
        var real = analisaMonitoringRealJuta_(getLoyaltiCell_(cells, mReal));
        if (!isFinite(target) || target < 0) target = 0;
        if (!isFinite(real) || real < 0) real = 0;
        var pct = target > 0 ? (real / target) * 100 : 0;
        var soDoH0 = analisaMonitoringTargetJuta_(getLoyaltiCell_(cells, mSoDoH0));
        var soDoH1 = analisaMonitoringTargetJuta_(getLoyaltiCell_(cells, mSoDoH1));
        if (!isFinite(soDoH0) || soDoH0 < 0) soDoH0 = 0;
        if (!isFinite(soDoH1) || soDoH1 < 0) soDoH1 = 0;

        var monEntry = null;
        if (kdSales || namaSales) {
          monEntry = ensureEntry(kdSales, namaSales, area);
          monEntry.monStores++;
          monEntry.monTarget += target;
          monEntry.monReal += real;
          if (target > 0 && real >= target) monEntry.monAchievedStores++;
          if (target > 0 && real <= 0) monEntry.monZeroStores++;
        }

        var monAss = monEntry && monEntry.ass ? monEntry.ass : getLaporanAssNameBackend_(kdSales, namaSales);
        if (!monAss) monAss = "LAINNYA";
        var planInfo = planStoreMap[kodeOutlet.toUpperCase()];
        var monRec = {
          kodeToko: kodeOutlet,
          namaToko: namaOutlet,
          area: area,
          kdSales: kdSales,
          namaSales: namaSales,
          ass: monAss,
          status: status,
          kelas: kelas,
          target: analisaRound_(target),
          real: analisaRound_(real),
          pct: analisaRound_(pct),
          soDoH0: analisaRound_(soDoH0),
          soDoH1: analisaRound_(soDoH1),
          planLoyalti: 0,
          realLoyalti: 0,
          planSegment: "",
          planAchievement: 0
        };
        if (planInfo) {
          monRec.planLoyalti = analisaRound_(planInfo.plan);
          monRec.realLoyalti = analisaRound_(planInfo.real);
          monRec.planSegment = planInfo.segment;
          monRec.planAchievement = planInfo.plan > 0 ? analisaRound_((planInfo.real / planInfo.plan) * 100) : 0;
        }
        monitoringStores.push(monRec);
        monitoringStoreMap[kodeOutlet.toUpperCase()] = monRec;
        monTargetSum += target;
        monRealSum += real;
        if (target > 0 && real >= target) monitoringInfo.achievedStores++;
        if (target > 0 && real <= 0) monitoringInfo.zeroRealStores++;
      });

      // Toko dengan capaian terendah / real 0 tampil lebih dulu.
      monitoringStores.sort(function(a, b) {
        var az = (a.target > 0 && a.real <= 0) ? 0 : 1;
        var bz = (b.target > 0 && b.real <= 0) ? 0 : 1;
        if (az !== bz) return az - bz;
        if (Math.abs(a.pct - b.pct) > 0.0001) return a.pct - b.pct;
        return b.target - a.target;
      });
      monitoringInfo.totalStores = monitoringStores.length;
      monitoringInfo.totalTarget = analisaRound_(monTargetSum);
      monitoringInfo.totalReal = analisaRound_(monRealSum);
      monitoringInfo.achievement = monTargetSum > 0 ? analisaRound_((monRealSum / monTargetSum) * 100) : 0;
      monitoringInfo.stores = monitoringStores.slice(0, 400);
    }

    // Lengkapi toko prioritas dengan capaian Monitoring Loyalti (bila toko ada di monitoring).
    priorityStores.forEach(function(st) {
      var monKey = analisaTrim_(st.kodeToko).toUpperCase();
      var mon = monKey ? monitoringStoreMap[monKey] : null;
      st.monFound = !!mon;
      st.monTarget = mon ? mon.target : 0;
      st.monReal = mon ? mon.real : 0;
      st.monPct = mon ? mon.pct : 0;
      st.monStatus = mon ? mon.status : "";
      st.monKelas = mon ? mon.kelas : "";
    });

    // Toko prioritas: real 0 lebih dulu, lalu selisih plan-real terbesar.
    priorityStores.sort(function(a, b) {
      var az = a.real <= 0 ? 0 : 1;
      var bz = b.real <= 0 ? 0 : 1;
      if (az !== bz) return az - bz;
      var ag = (a.plan - a.real) > 0 ? (a.plan - a.real) : 0;
      var bg = (b.plan - b.real) > 0 ? (b.plan - b.real) : 0;
      if (Math.abs(bg - ag) > 0.0001) return bg - ag;
      return b.plan - a.plan;
    });
    priorityStores = priorityStores.slice(0, 150);

    var salesmen = entries.map(function(e) {
      var brandsOut = {};
      Object.keys(e.brands || {}).forEach(function(b) {
        brandsOut[b] = {
          ec: analisaRound_(e.brands[b].ec),
          omset: analisaRound_(e.brands[b].omset)
        };
      });
      return {
        kdSales: e.kdSales,
        namaSales: e.namaSales,
        depo: e.depo,
        kdAss: e.kdAss,
        namaAss: e.namaAss,
        ass: e.ass,
        laporanRows: e.laporanRows,
        ecKsni: analisaRound_(e.ecKsni),
        omsetKsni: analisaRound_(e.omsetKsni),
        ecAll: analisaRound_(e.ecAll),
        omsetAll: analisaRound_(e.omsetAll),
        omset: analisaRound_(e.omsetKsni),
        noo: analisaRound_(e.noo),
        brands: brandsOut,
        plan: analisaRound_(e.plan),
        real: analisaRound_(e.real),
        target: analisaRound_(e.target),
        planUp: analisaRound_(e.planUp),
        realUp: analisaRound_(e.realUp),
        planDown: analisaRound_(e.planDown),
        realDown: analisaRound_(e.realDown),
        stores: e.stores,
        plannedStores: e.plannedStores,
        zeroRealStores: e.zeroRealStores,
        zeroRealPlan: analisaRound_(e.zeroRealPlan),
        upStores: e.upStores,
        downStores: e.downStores,
        monStores: e.monStores,
        monTarget: analisaRound_(e.monTarget),
        monReal: analisaRound_(e.monReal),
        monAchievedStores: e.monAchievedStores,
        monZeroStores: e.monZeroStores,
        monAchievement: e.monTarget > 0 ? analisaRound_((e.monReal / e.monTarget) * 100) : 0,
        pendingRows: e.pendingRows,
        pendingBatches: e.pendingBatches,
        batchIds: e.batchIds,
        achievement: e.plan > 0 ? analisaRound_((e.real / e.plan) * 100) : 0,
        gap: analisaRound_(Math.max(0, e.plan - e.real))
      };
    });

    var laporanSalesmanCount = 0;
    var pendingSalesmanCount = 0;
    salesmen.forEach(function(s) {
      if (s.laporanRows > 0) laporanSalesmanCount++;
      if (s.pendingRows > 0) pendingSalesmanCount++;
    });

    return {
      success: true,
      generatedAt: Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy HH:mm:ss"),
      date: dateKey,
      today: todayKey,
      latestDate: availableDates.length ? availableDates[0] : "",
      availableDates: availableDates.slice(0, 14),
      laporan: {
        rowCount: laporanRowCount,
        salesmanCount: laporanSalesmanCount,
        totalEcKsni: analisaRound_(laporanEcKsni),
        totalOmsetKsni: analisaRound_(laporanOmsetKsni),
        totalEcAll: analisaRound_(laporanEcAll),
        totalOmsetAll: analisaRound_(laporanOmsetAll),
        totalOmset: analisaRound_(laporanOmsetKsni),
        totalNoo: analisaRound_(laporanNoo)
      },
      pending: {
        totalRows: pendingRowsTotal,
        totalBatches: Object.keys(pendingBatchesMap).length,
        salesmanCount: pendingSalesmanCount
      },
      loyalti: {
        rayonInfo: rayonInfo,
        totalStores: loyaltiTotals.stores,
        plannedStores: loyaltiTotals.plannedStores,
        zeroRealStores: loyaltiTotals.zeroRealStores,
        zeroRealPlan: loyaltiTotals.zeroRealPlan,
        upStores: loyaltiTotals.upStores,
        downStores: loyaltiTotals.downStores,
        totalPlan: loyaltiTotals.plan,
        totalReal: loyaltiTotals.real,
        totalTarget: loyaltiTotals.target,
        achievement: loyaltiTotals.achievement,
        planUp: segmentInfo.planUp || null,
        planDown: segmentInfo.planDown || null,
        priorityStores: priorityStores
      },
      monitoring: monitoringInfo,
      salesmen: salesmen
    };
  } catch (err) {
    return { success: false, message: "Gagal menyusun Analisa Harian: " + err.message };
  }
}

function getLoyaltiPendingSheet_(createIfMissing) {
  var nameKey = String(LOYALTI_SPREADSHEET_ID) + "|name|" + LOYALTI_PENDING_SHEET_NAME;
  if (_LAPORAN_SHEET_CACHE_[nameKey]) return _LAPORAN_SHEET_CACHE_[nameKey];
  var ss = laporanOpenSpreadsheet_(LOYALTI_SPREADSHEET_ID);
  var sheet = ss.getSheetByName(LOYALTI_PENDING_SHEET_NAME);
  if (!sheet && createIfMissing) {
    try {
      sheet = ss.insertSheet(LOYALTI_PENDING_SHEET_NAME);
    } catch (createErr) {
      sheet = ss.getSheetByName(LOYALTI_PENDING_SHEET_NAME);
    }
    if (sheet) {
      try {
        sheet.getRange(1, 1, 1, LOYALTI_PENDING_HEADERS.length).setValues([LOYALTI_PENDING_HEADERS]);
        try { sheet.setFrozenRows(1); } catch (freezeErr) {}
      } catch (headerErr) {}
    }
  }
  if (sheet) _LAPORAN_SHEET_CACHE_[nameKey] = sheet;
  return sheet;
}

function loyaltiPendingNum_(value) {
  if (value === "" || value === null || value === undefined) return "";
  var num = Number(value);
  return isNaN(num) ? "" : num;
}

function loyaltiPendingObjectFromRow_(r, rowNumber) {
  var row = r || [];
  function txt(idx) {
    return String(row[idx] === undefined || row[idx] === null ? "" : row[idx]).trim();
  }
  var tglRaw = row[2];
  var tanggal = "";
  if (Object.prototype.toString.call(tglRaw) === "[object Date]" && !isNaN(tglRaw.getTime())) {
    tanggal = Utilities.formatDate(tglRaw, "GMT+7", "yyyy-MM-dd");
  } else {
    tanggal = txt(2);
  }
  var waktuRaw = row[1];
  var waktuInput = "";
  if (Object.prototype.toString.call(waktuRaw) === "[object Date]" && !isNaN(waktuRaw.getTime())) {
    waktuInput = Utilities.formatDate(waktuRaw, "GMT+7", "dd/MM/yyyy HH:mm:ss");
  } else {
    waktuInput = txt(1);
  }
  var validRaw = row[26];
  var validatedAt = "";
  if (Object.prototype.toString.call(validRaw) === "[object Date]" && !isNaN(validRaw.getTime())) {
    validatedAt = Utilities.formatDate(validRaw, "GMT+7", "dd/MM/yyyy HH:mm:ss");
  } else {
    validatedAt = txt(26);
  }
  return {
    sheetRow: rowNumber,
    batchId: txt(0),
    waktuInput: waktuInput,
    tanggal: tanggal,
    jenis: txt(3).toUpperCase(),
    targetSheetRow: Number(row[4]) || 0,
    kodeToko: txt(5),
    namaToko: txt(6),
    area: txt(7),
    kodeSales: txt(8),
    namaSales: txt(9),
    kodeAss: txt(10),
    namaAss: txt(11),
    plan: loyaltiPendingNum_(row[12]),
    real: loyaltiPendingNum_(row[13]),
    voucher: txt(14),
    keterangan: txt(15),
    stok: {
      wfr2k: loyaltiPendingNum_(row[16]),
      wfr1k: loyaltiPendingNum_(row[17]),
      nextar2k: loyaltiPendingNum_(row[18]),
      nextarChocopie: loyaltiPendingNum_(row[19]),
      ahh500: loyaltiPendingNum_(row[20]),
      siip1k: loyaltiPendingNum_(row[21]),
      siip2k: loyaltiPendingNum_(row[22]),
      pasta500: loyaltiPendingNum_(row[23])
    },
    status: txt(24) || LOYALTI_PENDING_STATUS.pending,
    validatedBy: txt(25),
    validatedAt: validatedAt
  };
}

/** Ambil data pending Plan Loyalti (hanya tanggal hari ini, karena reset harian). */
var LOYALTI_PENDING_CLEANUP_PROP = "LOYALTI_PENDING_LAST_CLEANUP_DATE";
var _loyaltiPendingCleanupDoneFor = "";

/**
 * Bersihkan daftar staging PENDING PLAN LOYALTI saat pergantian hari (WIB):
 * baris berstatus TERVALIDASI atau DITOLAK dihapus otomatis (sekali per hari).
 * Data yang sudah masuk ke sheet Plan UP/DOWN dan KONSEP tidak disentuh.
 */
function ensureLoyaltiPendingCleanup_() {
  var today = getLoyaltiTodayKey_();
  if (_loyaltiPendingCleanupDoneFor === today) return { cleaned: 0, skipped: true };
  var props = null;
  try { props = PropertiesService.getScriptProperties(); } catch (e) { props = null; }
  var lastDate = "";
  if (props) {
    try { lastDate = String(props.getProperty(LOYALTI_PENDING_CLEANUP_PROP) || ""); } catch (e2) { lastDate = ""; }
  }
  if (lastDate === today) {
    _loyaltiPendingCleanupDoneFor = today;
    return { cleaned: 0, skipped: true };
  }

  var cleaned = 0;
  try {
    var sheet = getLoyaltiPendingSheet_(false);
    if (sheet) {
      var lastRow = sheet.getLastRow();
      if (lastRow >= 2) {
        var statuses = sheet.getRange(2, 25, lastRow - 1, 1).getValues();
        var targets = [];
        for (var i = 0; i < statuses.length; i++) {
          var st = String(statuses[i][0] === undefined || statuses[i][0] === null ? "" : statuses[i][0]).trim().toUpperCase();
          if (st === LOYALTI_PENDING_STATUS.validated.toUpperCase() || st === LOYALTI_PENDING_STATUS.rejected.toUpperCase()) {
            targets.push(i + 2);
          }
        }
        cleaned = laporanDeleteRowsGrouped_(sheet, targets);
        if (cleaned > 0) laporanInvalidateDataCaches_(["loyalti", "analisa"]);
      }
    }
  } catch (cleanErr) {}

  if (props) {
    try { props.setProperty(LOYALTI_PENDING_CLEANUP_PROP, today); } catch (e3) {}
  }
  _loyaltiPendingCleanupDoneFor = today;
  return { cleaned: cleaned };
}

function getLoyaltiPendingData_(jenis) {
  try { ensureLoyaltiPendingCleanup_(); } catch (cleanErr0) {}
  var sheet = getLoyaltiPendingSheet_(false);
  if (!sheet) return [];
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var width = Math.max(sheet.getLastColumn(), LOYALTI_PENDING_HEADERS.length);
  var startRow = Math.max(2, lastRow - 399);
  var data = sheet.getRange(startRow, 1, lastRow - startRow + 1, width).getValues();
  var todayKey = getLoyaltiTodayKey_();
  var filterJenis = String(jenis || "").trim().toUpperCase();
  var list = [];

  for (var i = 0; i < data.length; i++) {
    var item = loyaltiPendingObjectFromRow_(data[i] || [], startRow + i);
    if (!item.batchId) continue;
    if (filterJenis && item.jenis !== filterJenis) continue;
    if (item.tanggal && item.tanggal !== todayKey) continue;
    list.push(item);
  }
  return list;
}

function loyaltiBuildBatchId_(kode) {
  var now = new Date();
  return Utilities.formatDate(now, "GMT+7", "yyyyMMddHHmmss") + "-" +
    String(kode || "0").replace(/[^A-Za-z0-9]/g, "").slice(0, 14) + "-" +
    String(Math.floor(Math.random() * 9000) + 1000);
}

/**
 * Simpan input salesman ke sheet staging PENDING PLAN LOYALTI.
 * Bila sudah ada data pending hari ini untuk jenis + kode toko yang sama,
 * baris pending tersebut diperbarui (bukan menambah baris baru).
 */
function insertLoyaltiPending_(jenis, p) {
  try {
    var sheet = getLoyaltiPendingSheet_(true);
    if (!sheet) {
      return { success: false, message: "Sheet staging PENDING PLAN LOYALTI tidak dapat dibuat." };
    }
    var jenisUpper = String(jenis || "").trim().toUpperCase();
    var kodeUpper = String(p.kodeToko || "").trim().toUpperCase();
    var todayKey = getLoyaltiTodayKey_();
    var now = new Date();
    var width = LOYALTI_PENDING_HEADERS.length;
    var lastRow = sheet.getLastRow();
    var existingRow = 0;
    var existingBatch = "";

    if (lastRow >= 2) {
      var data = sheet.getRange(2, 1, lastRow - 1, width).getValues();
      for (var i = 0; i < data.length; i++) {
        var r = data[i] || [];
        var rStatus = String(r[24] === undefined || r[24] === null ? "" : r[24]).trim().toUpperCase();
        var rJenis = String(r[3] === undefined || r[3] === null ? "" : r[3]).trim().toUpperCase();
        var rKode = String(r[5] === undefined || r[5] === null ? "" : r[5]).trim().toUpperCase();
        if (rStatus !== LOYALTI_PENDING_STATUS.pending.toUpperCase()) continue;
        if (rJenis !== jenisUpper) continue;
        if (rKode !== kodeUpper) continue;
        var tglRaw = r[2];
        var tanggal = Object.prototype.toString.call(tglRaw) === "[object Date]" && !isNaN(tglRaw.getTime())
          ? Utilities.formatDate(tglRaw, "GMT+7", "yyyy-MM-dd")
          : String(tglRaw === undefined || tglRaw === null ? "" : tglRaw).trim();
        if (tanggal && tanggal !== todayKey) continue;
        existingRow = i + 2;
        existingBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
        break;
      }
    }

    var batchId = existingBatch || loyaltiBuildBatchId_(p.kodeToko);
    var stok = p.stokValues || ["", "", "", "", "", "", "", ""];
    var rowValues = [
      batchId,
      now,
      todayKey,
      jenisUpper,
      p.targetSheetRow || "",
      p.kodeToko || "",
      p.namaToko || "",
      p.area || "",
      p.kodeSales || "",
      p.namaSales || "",
      p.kodeAss || "",
      p.namaAss || "",
      p.planNum === "" ? "" : p.planNum,
      p.realNum === "" ? "" : p.realNum,
      p.voucherText || "",
      p.keteranganText || "",
      stok[0] === undefined ? "" : stok[0],
      stok[1] === undefined ? "" : stok[1],
      stok[2] === undefined ? "" : stok[2],
      stok[3] === undefined ? "" : stok[3],
      stok[4] === undefined ? "" : stok[4],
      stok[5] === undefined ? "" : stok[5],
      stok[6] === undefined ? "" : stok[6],
      stok[7] === undefined ? "" : stok[7],
      LOYALTI_PENDING_STATUS.pending,
      "",
      ""
    ];
    var targetRow = existingRow || getNextRowInCol(sheet, 1, 2);
    sheet.getRange(targetRow, 1, 1, width).setValues([rowValues]);
    laporanInvalidateDataCaches_(["loyalti", "analisa"]);

    return {
      success: true,
      pending: true,
      batchId: batchId,
      sheetRow: targetRow,
      message: (existingRow ? "Perubahan data " : "Data ") + "Plan Loyalti " + jenisUpper +
        " berhasil dikirim dan menunggu validasi ASS."
    };
  } catch (err) {
    return { success: false, message: "Gagal mengirim data ke antrian validasi: " + err.message };
  }
}

function loyaltiNormDepo_(value) {
  return String(value === undefined || value === null ? "" : value)
    .toUpperCase()
    .replace(/\bPMA\b/g, " ")
    .replace(/[0-9]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function loyaltiPendingBelongsToValidator_(item, auth, validator) {
  if (!auth || !auth.allowed) return false;
  if (auth.isAdmin) return true;

  var authAss = String(auth.assName || "").trim().toUpperCase();
  var rowAss = String(item.namaAss || "").trim().toUpperCase();
  if (!rowAss) {
    var mapped = getLaporanAssNameBackend_(item.kodeSales, item.namaSales);
    rowAss = (mapped && mapped !== "LAINNYA") ? String(mapped).toUpperCase() : "";
  }
  if (authAss && rowAss) return rowAss === authAss;

  var userDepo = loyaltiNormDepo_(validator && validator.depo);
  var rowDepo = loyaltiNormDepo_(item.area);
  if (userDepo && rowDepo) return userDepo === rowDepo;
  if (authAss && !rowAss) return false;
  return true;
}

function applyLoyaltiPlanDownToSheet_(config, sheetRow, kodeToko, planNum, realNum) {
  var rowNum = Number(sheetRow);
  var firstDataRow = Number(config.dataStartRow) || ((Number(config.headerRow) || 1) + 1);
  if (!rowNum || rowNum < firstDataRow) {
    return { success: false, message: "Baris data tidak valid." };
  }
  var sheet = laporanGetSheetByGid_(config.ssId, config.gid);

  if (kodeToko) {
    // KODE OUTLET ada di kolom F (6).
    var rowKode = String(sheet.getRange(rowNum, 6).getDisplayValue() || "").trim();
    if (rowKode && rowKode.toUpperCase() !== String(kodeToko).trim().toUpperCase()) {
      return { success: false, message: "Kode toko tidak cocok dengan baris yang dipilih." };
    }
  }

  // PLAN di kolom J (10), REAL di kolom K (11).
  var planCell = sheet.getRange(rowNum, 10);
  var realCell = sheet.getRange(rowNum, 11);
  if (planNum === "") planCell.clearContent(); else planCell.setValue(planNum);
  if (realNum === "") realCell.clearContent(); else realCell.setValue(realNum);
  laporanInvalidateDataCaches_(["loyalti", "analisa"]);

  return {
    success: true,
    message: "PLAN dan REAL berhasil disimpan.",
    sheetRow: rowNum,
    plan: planNum,
    real: realNum
  };
}

function applyLoyaltiPlanUpToSheet_(config, p, options) {
  var opts = options || {};
  var sheet = laporanGetSheetByGid_(config.ssId, config.gid);
  var headerRow = Number(config.headerRow) || 1;
  var firstDataRow = Number(config.dataStartRow) || (headerRow + 1);
  var lastRow = sheet.getLastRow();
  var targetRow = 0;
  var kode = String(p.kode || "").trim();

  if (lastRow >= firstDataRow) {
    // KODE OUTLET ada di kolom F (6).
    var kodeColumn = sheet.getRange(firstDataRow, 6, lastRow - firstDataRow + 1, 1).getDisplayValues();
    for (var i = 0; i < kodeColumn.length; i++) {
      var rowKode = String(kodeColumn[i][0] === undefined || kodeColumn[i][0] === null ? "" : kodeColumn[i][0]).trim();
      if (rowKode.toUpperCase() === kode.toUpperCase()) {
        targetRow = firstDataRow + i;
        break;
      }
    }
  }

  var stokValues = p.stokValues || ["", "", "", "", "", "", "", ""];
  if (!targetRow) {
    // Baris baru: tulis blok B–W (kolom 2–23).
    targetRow = Math.max(lastRow + 1, firstDataRow);
    var newValues = [];
    for (var c = 0; c < 22; c++) newValues.push("");
    newValues[0] = String(p.kodeSales || "").trim();   // B KODE SALES
    newValues[1] = String(p.namaSales || "").trim();   // C NAMA SALES
    newValues[2] = String(p.kodeAss || "").trim();     // D KODE ASS
    newValues[3] = String(p.depo || "").trim();        // E AREA
    newValues[4] = kode;                               // F KODE OUTLET
    newValues[5] = String(p.namaToko || "").trim();    // G NAMA OUTLET
    newValues[8] = p.planNum;                          // J PLAN
    newValues[9] = p.realNum;                          // K REAL
    // L (VOUCHER) tidak ditulis agar rumus di sheet tetap utuh.
    newValues[13] = String(p.keteranganText || "");    // O KETERANGAN
    for (var st = 0; st < 8; st++) newValues[14 + st] = stokValues[st] === undefined ? "" : stokValues[st]; // P–W Stok
    sheet.getRange(targetRow, 2, 1, 22).setValues([newValues]);
  } else {
    // Lengkapi identitas yang belum ada pada baris yang sudah tersimpan.
    if (p.kodeSales) {
      if (!String(sheet.getRange(targetRow, 2).getDisplayValue() || "").trim()) sheet.getRange(targetRow, 2).setValue(String(p.kodeSales).trim());
    }
    if (p.namaSales) {
      if (!String(sheet.getRange(targetRow, 3).getDisplayValue() || "").trim()) sheet.getRange(targetRow, 3).setValue(String(p.namaSales).trim());
    }
    if (p.kodeAss) {
      if (!String(sheet.getRange(targetRow, 4).getDisplayValue() || "").trim()) sheet.getRange(targetRow, 4).setValue(String(p.kodeAss).trim());
    }
    if (p.depo) {
      if (!String(sheet.getRange(targetRow, 5).getDisplayValue() || "").trim()) sheet.getRange(targetRow, 5).setValue(String(p.depo).trim());
    }
    if (p.namaToko) {
      if (!String(sheet.getRange(targetRow, 7).getDisplayValue() || "").trim()) sheet.getRange(targetRow, 7).setValue(String(p.namaToko).trim());
    }

    // J PLAN, K REAL, O KETERANGAN.
    // L VOUCHER, M TOTAL, N % dibiarkan agar rumus di sheet tidak tertimpa.
    sheet.getRange(targetRow, 10).setValue(p.planNum === "" ? "" : p.planNum);
    sheet.getRange(targetRow, 11).setValue(p.realNum === "" ? "" : p.realNum);
    sheet.getRange(targetRow, 15).setValue(String(p.keteranganText || ""));

    // P–W Stok Toko (8 kolom).
    sheet.getRange(targetRow, 16, 1, 8).setValues([stokValues]);
  }

  // Untuk validasi massal, rebuild KONSEP ditunda agar cukup sekali di akhir.
  if (opts.skipKonsepRebuild) {
    laporanInvalidateDataCaches_(["loyalti", "analisa"]);
    return {
      success: true,
      message: "Data Plan Loyalti UP berhasil disimpan.",
      sheetRow: targetRow,
      plan: p.planNum,
      real: p.realNum,
      konsepUpdated: false,
      konsepRowCount: 0,
      konsepDeferred: true
    };
  }

  laporanInvalidateDataCaches_(["loyalti", "analisa"]);

  // Tulis ulang seluruh sheet KONSEP (gid 639460321) dari data Plan UP yang sudah terisi.
  var mirrorResult = { success: false, message: "Tujuan KONSEP belum dikonfigurasi." };
  try {
    if (typeof SpreadsheetApp.flush === "function") SpreadsheetApp.flush();
    mirrorResult = rebuildLoyaltiKonsepFromPlanUp_(config.mirror);
  } catch (mirrorErr) {
    mirrorResult = { success: false, message: mirrorErr.message };
  }

  return {
    success: true,
    message: "Data Plan Loyalti UP berhasil disimpan." +
      (mirrorResult.success
        ? " KONSEP diperbarui (" + mirrorResult.rowCount + " toko terisi)."
        : " Sinkron KONSEP gagal: " + mirrorResult.message),
    sheetRow: targetRow,
    plan: p.planNum,
    real: p.realNum,
    konsepUpdated: !!mirrorResult.success,
    konsepRowCount: mirrorResult.rowCount || 0
  };
}

/**
 * Validasi data pending Plan Loyalti UP/DOWN oleh ASS/Manager.
 * Data diterapkan ke sheet Plan UP/DOWN lalu status pending menjadi TERVALIDASI.
 */
function loyaltiPendingValidatorLabel_(auth, validator) {
  return String((auth && auth.label) || (validator && validator.namaSls) || "").trim() ||
    (auth && auth.isAdmin ? "Manager" : "ASS");
}

/**
 * Terapkan satu item pending Plan Loyalti ke sheet Plan UP/DOWN lalu tandai
 * TERVALIDASI. Dipakai oleh validasi satuan maupun validasi massal.
 */
function validateLoyaltiPendingItem_(sheet, item, auth, validator, todayKey, options) {
  var opts = options || {};
  if (!item) {
    return { success: false, message: "Data tidak ditemukan atau sudah diproses. Muat ulang data." };
  }
  if (item.tanggal !== todayKey) {
    return { success: false, message: "Data pending berasal dari tanggal sebelumnya dan tidak dapat divalidasi karena input Plan Loyalti sudah di-reset harian." };
  }

  var planNum = parseLoyaltiInputNumber_(item.plan);
  var realNum = parseLoyaltiInputNumber_(item.real);
  if (planNum === null || realNum === null) {
    return { success: false, message: "PLAN dan REAL harus berupa angka." };
  }
  if (planNum !== "" && planNum < 0) return { success: false, message: "PLAN tidak boleh negatif." };
  if (realNum !== "" && realNum < 0) return { success: false, message: "REAL tidak boleh negatif." };

  try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}

  var result = null;
  if (item.jenis === "UP") {
    var upCfg = LOYALTI_DATA_SOURCES.planUp;
    if (!upCfg || !upCfg.ssId || !upCfg.gid) {
      return { success: false, message: "Sumber Plan UP belum dikonfigurasi." };
    }
    var stokKeys = ["wfr2k", "wfr1k", "nextar2k", "nextarChocopie", "ahh500", "siip1k", "siip2k", "pasta500"];
    var stokValues = [];
    for (var s = 0; s < stokKeys.length; s++) {
      var sv = parseLoyaltiInputNumber_(item.stok[stokKeys[s]]);
      if (sv === null) return { success: false, message: "Nilai stok toko tidak valid." };
      if (sv !== "" && sv < 0) return { success: false, message: "Stok tidak boleh negatif." };
      stokValues.push(sv);
    }
    var kodeAssTxt = String(item.kodeAss || "").trim();
    var namaAssTxt = String(item.namaAss || "").trim();
    if (!namaAssTxt && (item.namaSales || item.kodeSales)) {
      var assNameBackend = getLaporanAssNameBackend_(item.kodeSales, item.namaSales);
      if (assNameBackend && assNameBackend !== "LAINNYA") {
        namaAssTxt = assNameBackend;
        if (!kodeAssTxt) kodeAssTxt = getLaporanAssKodeBackend_(namaAssTxt) || "";
      }
    }
    var depoTxt = String(item.area || "").trim();
    if (!depoTxt) depoTxt = resolveLoyaltiDepoByKode_(item.kodeToko);
    result = applyLoyaltiPlanUpToSheet_(upCfg, {
      kode: item.kodeToko,
      namaToko: item.namaToko,
      depo: depoTxt,
      kodeSales: item.kodeSales,
      namaSales: item.namaSales,
      kodeAss: kodeAssTxt,
      namaAss: namaAssTxt,
      planNum: planNum,
      realNum: realNum,
      voucherText: item.voucher,
      keteranganText: item.keterangan,
      stokValues: stokValues
    }, { skipKonsepRebuild: !!opts.skipKonsepRebuild });
  } else if (item.jenis === "DOWN") {
    var downCfg = LOYALTI_DATA_SOURCES.planDown;
    if (!downCfg || !downCfg.ssId || !downCfg.gid) {
      return { success: false, message: "Sumber Plan DOWN belum dikonfigurasi." };
    }
    result = applyLoyaltiPlanDownToSheet_(downCfg, item.targetSheetRow, item.kodeToko, planNum, realNum);
  } else {
    return { success: false, message: "Jenis Plan Loyalti tidak dikenal." };
  }

  if (!result || !result.success) {
    return result || { success: false, message: "Gagal memvalidasi data." };
  }

  var now = new Date();
  var validatorLabel = loyaltiPendingValidatorLabel_(auth, validator);
  sheet.getRange(item.sheetRow, 25, 1, 3).setValues([[
    LOYALTI_PENDING_STATUS.validated,
    validatorLabel,
    now
  ]]);
  laporanInvalidateDataCaches_(["loyalti", "analisa"]);

  var message = "Data Plan Loyalti " + item.jenis + " (" + item.kodeToko + ") berhasil divalidasi dan masuk ke sheet Plan " + item.jenis + ".";
  if (item.jenis === "UP" && !opts.skipKonsepRebuild) {
    message += result.konsepUpdated
      ? " KONSEP diperbarui (" + result.konsepRowCount + " toko terisi)."
      : " Sinkron KONSEP gagal: " + (result.message || "-");
  }

  return {
    success: true,
    rowCount: 1,
    batchId: item.batchId,
    jenis: item.jenis,
    kodeToko: item.kodeToko,
    message: message,
    result: result
  };
}

function validateLoyaltiPending(batchId, validator) {
  try {
    var batch = String(batchId || "").trim();
    if (!batch) return { success: false, message: "Batch data tidak valid." };

    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat memvalidasi Plan Loyalti." };
    }

    var sheet = getLoyaltiPendingSheet_(false);
    if (!sheet) return { success: false, message: "Belum ada data yang menunggu validasi." };
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Belum ada data yang menunggu validasi." };

    var width = LOYALTI_PENDING_HEADERS.length;
    var data = sheet.getRange(2, 1, lastRow - 1, width).getValues();
    var foundItem = null;
    var todayKey = getLoyaltiTodayKey_();

    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      if (rBatch !== batch) continue;
      var rStatus = String(r[24] === undefined || r[24] === null ? "" : r[24]).trim().toUpperCase();
      if (rStatus && rStatus !== LOYALTI_PENDING_STATUS.pending.toUpperCase()) continue;
      foundItem = loyaltiPendingObjectFromRow_(r, i + 2);
      break;
    }

    if (!foundItem) {
      return { success: false, message: "Data tidak ditemukan atau sudah diproses. Muat ulang data." };
    }
    if (foundItem.tanggal !== todayKey) {
      return { success: false, message: "Data pending berasal dari tanggal sebelumnya dan tidak dapat divalidasi karena input Plan Loyalti sudah di-reset harian." };
    }
    if (!loyaltiPendingBelongsToValidator_(foundItem, auth, validator)) {
      return { success: false, message: "Data ini milik tim ASS lain, tidak dapat Anda validasi." };
    }

    return validateLoyaltiPendingItem_(sheet, foundItem, auth, validator, todayKey);
  } catch (err) {
    return { success: false, message: "Gagal memvalidasi Plan Loyalti: " + err.message };
  }
}

/**
 * Validasi SEMUA data pending Plan Loyalti UP/DOWN sekaligus.
 * ASS hanya memproses data timnya; Manager/Admin memproses semua data.
 */
function validateAllLoyaltiPending(jenis, validator) {
  try {
    var jenisUpper = String(jenis || "").trim().toUpperCase();
    if (jenisUpper !== "UP" && jenisUpper !== "DOWN") {
      return { success: false, message: "Jenis Plan Loyalti tidak valid." };
    }
    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat memvalidasi Plan Loyalti." };
    }

    var sheet = getLoyaltiPendingSheet_(false);
    if (!sheet) return { success: false, message: "Belum ada data yang menunggu validasi." };
    var todayKey = getLoyaltiTodayKey_();
    var items = getLoyaltiPendingData_(jenisUpper);
    var candidates = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item || !item.batchId) continue;
      if (String(item.jenis || "").trim().toUpperCase() !== jenisUpper) continue;
      var statusUpper = String(item.status || "").trim().toUpperCase();
      if (statusUpper && statusUpper !== LOYALTI_PENDING_STATUS.pending.toUpperCase()) continue;
      if (item.tanggal !== todayKey) continue;
      if (!loyaltiPendingBelongsToValidator_(item, auth, validator)) continue;
      candidates.push(item);
    }

    if (!candidates.length) {
      return { success: false, message: "Tidak ada data Plan Loyalti " + jenisUpper + " yang menunggu validasi untuk akun Anda." };
    }

    var validated = 0;
    var validatedUp = 0;
    var failed = [];
    for (var c = 0; c < candidates.length; c++) {
      var res = validateLoyaltiPendingItem_(sheet, candidates[c], auth, validator, todayKey, { skipKonsepRebuild: true });
      if (res && res.success) {
        validated++;
        if (candidates[c].jenis === "UP") validatedUp++;
      } else {
        failed.push({
          kodeToko: candidates[c].kodeToko || "-",
          message: res && res.message ? res.message : "Gagal memvalidasi data."
        });
      }
    }

    if (!validated) {
      return {
        success: false,
        message: failed.length
          ? ("Gagal memvalidasi data Plan Loyalti " + jenisUpper + ": " + failed[0].message)
          : "Gagal memvalidasi data Plan Loyalti.",
        failed: failed
      };
    }

    var konsepNote = "";
    if (validatedUp > 0) {
      try {
        if (typeof SpreadsheetApp.flush === "function") SpreadsheetApp.flush();
        var upCfg = LOYALTI_DATA_SOURCES.planUp;
        var mirrorResult = rebuildLoyaltiKonsepFromPlanUp_(upCfg && upCfg.mirror);
        konsepNote = mirrorResult && mirrorResult.success
          ? " KONSEP diperbarui (" + (mirrorResult.rowCount || 0) + " toko terisi)."
          : " Sinkron KONSEP gagal: " + (mirrorResult && mirrorResult.message ? mirrorResult.message : "-");
      } catch (mirrorErr) {
        konsepNote = " Sinkron KONSEP gagal: " + mirrorErr.message;
      }
    }

    var msg = validated + " data Plan Loyalti " + jenisUpper + " berhasil divalidasi dan masuk ke sheet Plan " + jenisUpper + "." + konsepNote;
    if (failed.length) {
      msg += " " + failed.length + " data gagal diproses: " + failed[0].message +
        (failed.length > 1 ? " (dan " + (failed.length - 1) + " lainnya)" : "");
    }
    return {
      success: true,
      rowCount: validated,
      failedCount: failed.length,
      failed: failed,
      message: msg
    };
  } catch (err) {
    return { success: false, message: "Gagal memvalidasi semua Plan Loyalti: " + err.message };
  }
}

/** Tolak data pending Plan Loyalti (tidak masuk ke sheet Plan). */
function rejectLoyaltiPending(batchId, validator) {
  try {
    var batch = String(batchId || "").trim();
    if (!batch) return { success: false, message: "Batch data tidak valid." };

    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat menolak Plan Loyalti." };
    }

    var sheet = getLoyaltiPendingSheet_(false);
    if (!sheet) return { success: false, message: "Belum ada data yang menunggu validasi." };
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) return { success: false, message: "Belum ada data yang menunggu validasi." };

    var width = LOYALTI_PENDING_HEADERS.length;
    var data = sheet.getRange(2, 1, lastRow - 1, width).getValues();
    var foundRowNumber = 0;
    var foundItem = null;

    for (var i = 0; i < data.length; i++) {
      var r = data[i] || [];
      var rBatch = String(r[0] === undefined || r[0] === null ? "" : r[0]).trim();
      if (rBatch !== batch) continue;
      var rStatus = String(r[24] === undefined || r[24] === null ? "" : r[24]).trim().toUpperCase();
      if (rStatus && rStatus !== LOYALTI_PENDING_STATUS.pending.toUpperCase()) continue;
      foundRowNumber = i + 2;
      foundItem = loyaltiPendingObjectFromRow_(r, i + 2);
      break;
    }

    if (!foundItem) {
      return { success: false, message: "Data tidak ditemukan atau sudah diproses. Muat ulang data." };
    }
    if (!loyaltiPendingBelongsToValidator_(foundItem, auth, validator)) {
      return { success: false, message: "Data ini milik tim ASS lain, tidak dapat Anda tolak." };
    }

    var now = new Date();
    var validatorLabel = String(auth.label || (validator && validator.namaSls) || "").trim() || (auth.isAdmin ? "Manager" : "ASS");
    sheet.getRange(foundRowNumber, 25, 1, 3).setValues([[
      LOYALTI_PENDING_STATUS.rejected,
      validatorLabel,
      now
    ]]);
    laporanInvalidateDataCaches_(["loyalti", "analisa"]);

    return {
      success: true,
      rowCount: 1,
      batchId: batch,
      message: "Data Plan Loyalti " + foundItem.jenis + " (" + foundItem.kodeToko + ") ditolak dan tidak masuk ke sheet Plan."
    };
  } catch (err) {
    return { success: false, message: "Gagal menolak Plan Loyalti: " + err.message };
  }
}

function loyaltiPendingUpdateStatusRows_(sheet, items, status, validatorLabel) {
  if (!items || !items.length) return;
  var now = new Date();
  var i = 0;
  while (i < items.length) {
    var startRow = items[i].sheetRow;
    var count = 1;
    while (i + count < items.length && items[i + count].sheetRow === startRow + count) count++;
    var values = [];
    for (var k = 0; k < count; k++) values.push([status, validatorLabel, now]);
    sheet.getRange(startRow, 25, count, 3).setValues(values);
    i += count;
  }
}

/** Tolak SEMUA data pending Plan Loyalti UP/DOWN sekaligus. */
function rejectAllLoyaltiPending(jenis, validator) {
  try {
    var jenisUpper = String(jenis || "").trim().toUpperCase();
    if (jenisUpper !== "UP" && jenisUpper !== "DOWN") {
      return { success: false, message: "Jenis Plan Loyalti tidak valid." };
    }
    var auth = getLaporanValidatorInfo_(validator);
    if (!auth.allowed) {
      return { success: false, message: "Hanya ASS atau Manager yang dapat menolak Plan Loyalti." };
    }

    var sheet = getLoyaltiPendingSheet_(false);
    if (!sheet) return { success: false, message: "Belum ada data yang menunggu validasi." };
    var todayKey = getLoyaltiTodayKey_();
    var items = getLoyaltiPendingData_(jenisUpper);
    var candidates = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item || !item.batchId) continue;
      if (String(item.jenis || "").trim().toUpperCase() !== jenisUpper) continue;
      var statusUpper = String(item.status || "").trim().toUpperCase();
      if (statusUpper && statusUpper !== LOYALTI_PENDING_STATUS.pending.toUpperCase()) continue;
      if (item.tanggal !== todayKey) continue;
      if (!loyaltiPendingBelongsToValidator_(item, auth, validator)) continue;
      candidates.push(item);
    }

    if (!candidates.length) {
      return { success: false, message: "Tidak ada data Plan Loyalti " + jenisUpper + " yang menunggu validasi untuk akun Anda." };
    }

    var validatorLabel = loyaltiPendingValidatorLabel_(auth, validator);
    loyaltiPendingUpdateStatusRows_(sheet, candidates, LOYALTI_PENDING_STATUS.rejected, validatorLabel);
    laporanInvalidateDataCaches_(["loyalti", "analisa"]);

    return {
      success: true,
      rowCount: candidates.length,
      message: candidates.length + " data Plan Loyalti " + jenisUpper + " ditolak dan tidak masuk ke sheet Plan."
    };
  } catch (err) {
    return { success: false, message: "Gagal menolak semua Plan Loyalti: " + err.message };
  }
}

function parseLoyaltiInputNumber_(value) {
  if (value === undefined || value === null || String(value).trim() === "") return "";
  var str = String(value).trim().replace(",", ".");
  var num = Number(str);
  if (isNaN(num)) return null;
  return num;
}

/**
 * Simpan PLAN (kolom J) dan REAL (kolom K) untuk satu baris sheet Plan DOWN
 * (gid 214133200, kolom B–O, data mulai baris 9).
 * Hanya dipakai oleh halaman Plan Loyalti 15jt Down.
 */
function saveLoyaltiPlanDown(sheetRow, plan, real, kodeToko, extras) {
  var ex = extras || {};
  try {
    var config = LOYALTI_DATA_SOURCES.planDown;
    if (!config || !config.ssId || !config.gid) {
      return { success: false, message: "Sumber Plan Down belum dikonfigurasi." };
    }
    try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}

    var rowNum = Number(sheetRow);
    var firstDataRow = Number(config.dataStartRow) || ((Number(config.headerRow) || 1) + 1);
    if (!rowNum || rowNum < firstDataRow) {
      return { success: false, message: "Baris data tidak valid." };
    }

    var planNum = parseLoyaltiInputNumber_(plan);
    var realNum = parseLoyaltiInputNumber_(real);

    if (planNum === null || realNum === null) {
      return { success: false, message: "PLAN dan REAL harus berupa angka." };
    }
    if (planNum !== "" && planNum < 0) {
      return { success: false, message: "PLAN tidak boleh negatif." };
    }
    if (realNum !== "" && realNum < 0) {
      return { success: false, message: "REAL tidak boleh negatif." };
    }
    if (planNum === "" && realNum === "") {
      return { success: false, message: "Isi minimal PLAN atau REAL." };
    }

    var sheet = laporanGetSheetByGid_(config.ssId, config.gid);

    var rowKode = String(sheet.getRange(rowNum, 6).getDisplayValue() || "").trim();
    if (kodeToko) {
      // KODE OUTLET ada di kolom F (6).
      if (rowKode && rowKode.toUpperCase() !== String(kodeToko).trim().toUpperCase()) {
        return { success: false, message: "Kode toko tidak cocok dengan baris yang dipilih." };
      }
    }

    var submitter = ex.submitter || null;
    if (submitter && !getLaporanValidatorInfo_(submitter).allowed) {
      // Salesman: simpan ke antrian validasi ASS, belum menulis ke sheet Plan DOWN.
      var kodeSalesVal = String(ex.kodeSales || "").trim();
      if (!kodeSalesVal) kodeSalesVal = String(sheet.getRange(rowNum, 2).getDisplayValue() || "").trim();
      var namaSalesVal = String(ex.namaSales || "").trim();
      if (!namaSalesVal) namaSalesVal = String(sheet.getRange(rowNum, 3).getDisplayValue() || "").trim();
      var kodeAssVal = String(ex.kodeAss || "").trim();
      if (!kodeAssVal) kodeAssVal = String(sheet.getRange(rowNum, 4).getDisplayValue() || "").trim();
      var namaAssVal = String(ex.namaAss || "").trim();
      if (!namaAssVal && (kodeSalesVal || namaSalesVal)) {
        var assNameDown = getLaporanAssNameBackend_(kodeSalesVal, namaSalesVal);
        if (assNameDown && assNameDown !== "LAINNYA") namaAssVal = assNameDown;
      }
      var areaVal = String(ex.depo || "").trim();
      if (!areaVal) areaVal = String(sheet.getRange(rowNum, 5).getDisplayValue() || "").trim();
      var namaTokoVal = String(ex.namaToko || "").trim();
      if (!namaTokoVal) namaTokoVal = String(sheet.getRange(rowNum, 7).getDisplayValue() || "").trim();
      return insertLoyaltiPending_("DOWN", {
        kodeToko: String(kodeToko || rowKode || "").trim(),
        namaToko: namaTokoVal,
        area: areaVal,
        kodeSales: kodeSalesVal,
        namaSales: namaSalesVal,
        kodeAss: kodeAssVal,
        namaAss: namaAssVal,
        targetSheetRow: rowNum,
        planNum: planNum,
        realNum: realNum,
        voucherText: "",
        keteranganText: "",
        stokValues: ["", "", "", "", "", "", "", ""]
      });
    }

    return applyLoyaltiPlanDownToSheet_(config, rowNum, kodeToko, planNum, realNum);
  } catch (err) {
    return { success: false, message: "Gagal menyimpan Plan Down: " + err.message };
  }
}

/**
 * DEPO otomatis untuk Plan UP: cari AREA toko pada sheet M LOYALTY
 * berdasarkan KODE TOKO. Dipakai saat baris KONSEP belum punya DEPO.
 */
function resolveLoyaltiDepoByKode_(kodeToko) {
  try {
    var src = LOYALTI_STORE_LIST_SOURCE;
    if (!src || !src.ssId || !src.gid) return "";
    var target = String(kodeToko || "").trim().toUpperCase();
    if (!target) return "";

    var sheet = laporanGetSheetByGid_(src.ssId, src.gid);
    var lastRow = sheet.getLastRow();
    if (lastRow < 1) return "";
    var readStart = Math.max(1, Number(src.startColumn) || 1);
    var readEnd = Math.max(readStart, Number(src.endColumn) || Math.max(sheet.getLastColumn(), readStart));
    var data = sheet.getRange(1, readStart, lastRow, readEnd - readStart + 1).getDisplayValues();
    var headerIndex = Math.max(0, (Number(src.headerRow) || 1) - 1);
    var headers = data[headerIndex] || [];

    var kodeIdx = -1;
    for (var i = 0; i < headers.length; i++) {
      var h = String(headers[i]).toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (h === "KODEOUTLET" || h === "KODETOKO") { kodeIdx = i; break; }
    }
    if (kodeIdx < 0) return "";

    for (var r = headerIndex + 1; r < data.length; r++) {
      var row = data[r] || [];
      var rowKode = String(row[kodeIdx] === undefined || row[kodeIdx] === null ? "" : row[kodeIdx]).trim().toUpperCase();
      if (rowKode === target) {
        return String(row[0] === undefined || row[0] === null ? "" : row[0]).trim();
      }
    }
  } catch (err) {}
  return "";
}

/**
 * Simpan data Plan Loyalti 15jt UP pada sheet Plan UP (gid 218046208), kolom B–W.
 * Layout: B KODE SALES, C NAMA SALES, D KODE ASS, E AREA, F KODE OUTLET,
 *         G NAMA OUTLET, H TARGET, I KELAS, J PLAN, K REAL, L VOUCHER,
 *         M TOTAL, N %, O KETERANGAN, P–W Stok Toko
 *         (WFR2K, WFR1K, NEXTAR 2K, NEXTAR CHOCOPIE, AHH 500, SIIP 1K, SIIP2K, PASTA 500).
 * Baris baru dibuat bila toko belum ada.
 */
function saveLoyaltiPlanUp(kodeToko, namaToko, depo, plan, real, kodeSales, namaSales, extras) {
  var ex = extras || {};
  try {
    var config = LOYALTI_DATA_SOURCES.planUp;
    if (!config || !config.ssId || !config.gid) {
      return { success: false, message: "Sumber Plan UP belum dikonfigurasi." };
    }
    try { ensureLoyaltiDailyReset_(); } catch (resetErr) {}

    var kode = String(kodeToko || "").trim();
    if (!kode) {
      return { success: false, message: "Kode toko tidak valid." };
    }

    // DEPO otomatis bila belum dikirim / kosong.
    var depoTxt = String(depo === undefined || depo === null ? "" : depo).trim();
    if (!depoTxt) depoTxt = resolveLoyaltiDepoByKode_(kode);

    // TYPE SALESMAN otomatis: 5 huruf pertama nama sales.
    var namaSalesTxt = String(namaSales === undefined || namaSales === null ? "" : namaSales).trim();
    var typeSalesmanTxt = String(ex.typeSalesman === undefined || ex.typeSalesman === null ? "" : ex.typeSalesman).trim();
    if (!typeSalesmanTxt && namaSalesTxt) {
      typeSalesmanTxt = namaSalesTxt.toUpperCase().replace(/\s+/g, " ").trim().slice(0, 5).trim();
    }

    // KODE ASS & NAMA ASS otomatis dari pemetaan ASSDA bila belum dikirim.
    var kodeSalesTxt = String(kodeSales === undefined || kodeSales === null ? "" : kodeSales).trim();
    var kodeAssTxt = String(ex.kodeAss === undefined || ex.kodeAss === null ? "" : ex.kodeAss).trim();
    var namaAssTxt = String(ex.namaAss === undefined || ex.namaAss === null ? "" : ex.namaAss).trim();
    if (!namaAssTxt && (namaSalesTxt || kodeSalesTxt)) {
      var assNameBackend = getLaporanAssNameBackend_(kodeSalesTxt, namaSalesTxt);
      if (assNameBackend && assNameBackend !== "LAINNYA") {
        namaAssTxt = assNameBackend;
        if (!kodeAssTxt) kodeAssTxt = getLaporanAssKodeBackend_(assNameBackend) || "";
      }
    }

    var planNum = parseLoyaltiInputNumber_(plan);
    var realNum = parseLoyaltiInputNumber_(real);

    if (planNum === null || realNum === null) {
      return { success: false, message: "PLAN dan REALISASI harus berupa angka." };
    }
    if (planNum !== "" && planNum < 0) {
      return { success: false, message: "PLAN tidak boleh negatif." };
    }
    if (realNum !== "" && realNum < 0) {
      return { success: false, message: "REALISASI tidak boleh negatif." };
    }

    // Kategori Stok Toko (P–W: WFR2K s/d PASTA 500).
    var stokKeys = [
      ["wfr2k", "WFR2K"],
      ["wfr1k", "WFR1K"],
      ["nextar2k", "NEXTAR 2K"],
      ["nextarChocopie", "NEXTAR CHOCOPIE"],
      ["ahh500", "AHH 500"],
      ["siip1k", "SIIP 1K"],
      ["siip2k", "SIIP2K"],
      ["pasta500", "PASTA 500"]
    ];
    var stokValues = [];
    var hasStok = false;
    for (var s = 0; s < stokKeys.length; s++) {
      var stokVal = parseLoyaltiInputNumber_(ex[stokKeys[s][0]]);
      if (stokVal === null) {
        return { success: false, message: "Stok " + stokKeys[s][1] + " harus berupa angka." };
      }
      if (stokVal !== "" && stokVal < 0) {
        return { success: false, message: "Stok " + stokKeys[s][1] + " tidak boleh negatif." };
      }
      if (stokVal !== "") hasStok = true;
      stokValues.push(stokVal);
    }

    var voucherText = String(ex.voucher === undefined || ex.voucher === null ? "" : ex.voucher).trim();
    var keteranganText = String(ex.keterangan === undefined || ex.keterangan === null ? "" : ex.keterangan).trim();

    if (planNum === "" && realNum === "" && !hasStok && !voucherText && !keteranganText) {
      return { success: false, message: "Isi minimal salah satu data PLAN, REALISASI, atau Stok Toko." };
    }

    var submitter = ex.submitter || null;
    if (submitter && !getLaporanValidatorInfo_(submitter).allowed) {
      // Salesman: simpan ke antrian validasi ASS, belum menulis ke sheet Plan UP.
      return insertLoyaltiPending_("UP", {
        kodeToko: kode,
        namaToko: String(namaToko === undefined || namaToko === null ? "" : namaToko).trim(),
        area: depoTxt,
        kodeSales: kodeSalesTxt,
        namaSales: namaSalesTxt,
        kodeAss: kodeAssTxt,
        namaAss: namaAssTxt,
        targetSheetRow: "",
        planNum: planNum,
        realNum: realNum,
        voucherText: voucherText,
        keteranganText: keteranganText,
        stokValues: stokValues
      });
    }

    return applyLoyaltiPlanUpToSheet_(config, {
      kode: kode,
      namaToko: String(namaToko === undefined || namaToko === null ? "" : namaToko).trim(),
      depo: depoTxt,
      kodeSales: kodeSalesTxt,
      namaSales: namaSalesTxt,
      kodeAss: kodeAssTxt,
      namaAss: namaAssTxt,
      planNum: planNum,
      realNum: realNum,
      voucherText: voucherText,
      keteranganText: keteranganText,
      stokValues: stokValues
    });
  } catch (err) {
    return { success: false, message: "Gagal menyimpan Plan UP: " + err.message };
  }
}

function isLoyaltiPlanUpFilledValue_(value) {
  var s = String(value === undefined || value === null ? "" : value).trim();
  return s !== "" && s !== "-";
}

/**
 * TYPE SALESMAN dari NAMA SALESMAN: ambil prefix sebelum "-" (mis. AEPDA-ADAN SAPUTRA -> AEPDA);
 * bila tidak ada "-", pakai 5 karakter pertama.
 */
function deriveLoyaltiTypeSalesman_(namaSales) {
  var s = String(namaSales === undefined || namaSales === null ? "" : namaSales).trim();
  if (!s) return "";
  var dash = s.indexOf("-");
  if (dash > 0) return s.slice(0, dash).trim().toUpperCase();
  return s.toUpperCase().replace(/\s+/g, " ").trim().slice(0, 5).trim();
}

/**
 * Tulis ulang seluruh data sheet KONSEP (gid 639460321) dari sheet Plan UP.
 * Hanya toko yang sudah terisi (PLAN / REAL / KETERANGAN / Stok) yang dimasukkan,
 * sehingga tidak ada baris lama/stale dan urutan mengikuti sheet Plan UP.
 * Kolom A–T: DEPO, KODE SALESMAN, NAMA SALESMAN, TYPE SALESMAN, KODE ASS, NAMA ASS,
 *            KODE TOKO, NAMA TOKO, PLAN, REALISASI, VOUCHER, KETERANGAN, 8 kolom Stok.
 */
function rebuildLoyaltiKonsepFromPlanUp_(mirror) {
  if (!mirror || !mirror.ssId || !mirror.gid) {
    return { success: false, message: "Tujuan KONSEP belum dikonfigurasi." };
  }
  var config = LOYALTI_DATA_SOURCES.planUp;
  if (!config || !config.ssId || !config.gid) {
    return { success: false, message: "Sumber Plan UP belum dikonfigurasi." };
  }

  var source = readLoyaltiSource_({
    ssId: config.ssId,
    gid: config.gid,
    headerRow: config.headerRow,
    subHeaderRow: config.subHeaderRow,
    dataStartRow: config.dataStartRow,
    startColumn: config.startColumn,
    endColumn: config.endColumn
  });

  var filledRows = (source.rows || []).filter(function(row) {
    var cells = row && row.cells ? row.cells : [];
    var kodeSales = String(cells[0] === undefined || cells[0] === null ? "" : cells[0]).trim();
    if (!kodeSales) return false; // lewati baris ringkasan / tanpa KODE SALES
    // Kolom manual: J PLAN (8), K REAL (9), O KETERANGAN (13), P–W Stok (14–21).
    var checkIdx = [8, 9, 13, 14, 15, 16, 17, 18, 19, 20, 21];
    for (var i = 0; i < checkIdx.length; i++) {
      if (isLoyaltiPlanUpFilledValue_(cells[checkIdx[i]])) return true;
    }
    return false;
  });

  var output = filledRows.map(function(row) {
    var c = row.cells || [];
    function cell(idx) {
      return c[idx] === undefined || c[idx] === null ? "" : String(c[idx]).trim();
    }
    var kodeSales = cell(0);
    var namaSales = cell(1);
    var assName = getLaporanAssNameBackend_(kodeSales, namaSales);
    if (!assName || assName === "LAINNYA") assName = "";
    var assKode = assName ? (getLaporanAssKodeBackend_(assName) || "") : "";
    // Fallback KODE ASS ke kolom D Plan UP bila mapping tidak menemukan.
    if (!assKode) assKode = cell(2);
    var values = [
      cell(3),                       // A DEPO <- AREA
      kodeSales,                     // B KODE SALESMAN
      namaSales,                     // C NAMA SALESMAN
      deriveLoyaltiTypeSalesman_(namaSales), // D TYPE SALESMAN
      assKode,                       // E KODE ASS
      assName,                       // F NAMA ASS
      cell(4),                       // G KODE TOKO <- KODE OUTLET
      cell(5),                       // H NAMA TOKO <- NAMA OUTLET
      cell(8),                       // I PLAN
      cell(9),                       // J REALISASI
      cell(10),                      // K VOUCHER
      cell(13)                       // L KETERANGAN
    ];
    for (var s = 0; s < 8; s++) values.push(cell(14 + s)); // M–T Stok
    return values;
  });

  var sheet = laporanGetSheetByGid_(mirror.ssId, mirror.gid);
  var firstRow = Number(mirror.dataStartRow) || ((Number(mirror.headerRow) || 1) + 1);
  var lastRow = sheet.getLastRow();

  // Hapus seluruh baris data lama, lalu tulis ulang dari awal.
  if (lastRow >= firstRow) {
    sheet.getRange(firstRow, 1, lastRow - firstRow + 1, 20).clearContent();
  }
  if (output.length) {
    sheet.getRange(firstRow, 1, output.length, 20).setValues(output);
  }
  laporanInvalidateDataCaches_(["loyalti", "analisa"]);

  return { success: true, rowCount: output.length };
}

/* ==========================================================================
   BERANDA — RINGKASAN PERFORMA (Scorecard, Toko Loyalti, Pengajuan)
   ========================================================================== */

var BERANDA_LOYALTI_CACHE_KEY = "BERANDA_LOYALTI_V1";
var BERANDA_LOYALTI_ALLOWED_AREAS = ["LUBUK PAKAM", "MEDAN TIMUR", "MEDAN SELATAN", "MEDAN UTARA"];
var BERANDA_SCORECARD_SS_ID = "1N0AB8WHFEOSVlwlaRpwljucGOrBXDGSxnjLjS1s6xgI";
var BERANDA_PENGAJUAN_SS_ID = "19ubFPaIp1ZPeUukWUkarl0lwHfabsQnoNQnqOr9nyL0";

// Cache Spreadsheet & Sheet per eksekusi agar openById()/getSheets() tidak
// dipanggil berulang kali dalam satu permintaan.
var _BERANDA_SS_CACHE_ = {};
var _BERANDA_SHEETS_MAP_ = {};

function berandaGetSheet_(ssId, gid) {
  var mapKey = ssId;
  var map = _BERANDA_SHEETS_MAP_[mapKey];
  var ss = _BERANDA_SS_CACHE_[ssId];
  if (!ss) {
    ss = SpreadsheetApp.openById(ssId);
    _BERANDA_SS_CACHE_[ssId] = ss;
  }
  if (!map) {
    map = {};
    var list = ss.getSheets();
    for (var i = 0; i < list.length; i++) {
      map[String(list[i].getSheetId())] = list[i];
    }
    _BERANDA_SHEETS_MAP_[mapKey] = map;
  }
  var sheet = map[String(gid)];
  if (!sheet) throw new Error("GID " + gid + " tidak ditemukan di dalam file Google Sheet ini.");
  return sheet;
}

var BERANDA_ASSDA_CODES = {
  "1001": "ASSDA - JEFRI SAPUTRA",
  "1002": "ASSDA - ANDRI PRATAMA",
  "1003": "ASSDA - RAJA HARI MUKTI",
  "1004": "ASSDA - TEGUH PRIHATIN",
  "1006": "ASSDA - HERMAN"
};

// 10 KPI utama Scorecard yang dipakai untuk skor komposit Beranda.
var BERANDA_SCORECARD_METRICS = [
  { key: "ksni", label: "KSNI", col: 7 },
  { key: "simba", label: "SIMBA", col: 10 },
  { key: "hp", label: "Hello Panda", col: 13 },
  { key: "noo", label: "NOO", col: 25 },
  { key: "wfr", label: "WFR-E02K", col: 29 },
  { key: "nxc", label: "NXC-E02K", col: 33 },
  { key: "sip", label: "SIP-E500", col: 36 },
  { key: "pst", label: "PST-E500", col: 39 },
  { key: "qty", label: "QTY WFR 2K", col: 44 },
  { key: "ipt", label: "IPT", col: 48 }
];

function berandaCell_(row, idx) {
  if (!row || idx === undefined || idx === null || idx < 0) return "";
  var value = row[idx];
  return value === undefined || value === null ? "" : String(value).trim();
}

function berandaRound_(num, digits) {
  var f = Math.pow(10, digits === undefined ? 2 : digits);
  var n = Number(num);
  if (!isFinite(n)) return 0;
  return Math.round(n * f) / f;
}

function berandaNorm_(value) {
  return String(value === undefined || value === null ? "" : value)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Pencocokan nama salesman yang tahan variasi penulisan
 * (mis. "TX2DA-YOGI PRAYUDA" vs "GDKDA-Yogi Prayuda", atau typo 1 huruf).
 */
function berandaNamesMatch_(a, b) {
  var na = berandaNorm_(a);
  var nb = berandaNorm_(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.indexOf(nb) !== -1 || nb.indexOf(na) !== -1)) return true;
  var ta = na.split(" ");
  var tb = nb.split(" ");
  var lenA = ta.length;
  var lenB = tb.length;
  if (!lenA || !lenB) return false;
  var matched = 0;
  for (var i = 0; i < lenA; i++) {
    if (tb.indexOf(ta[i]) !== -1) matched++;
  }
  return (matched / Math.max(lenA, lenB)) >= 0.6;
}

function berandaIsManager_(user) {
  if (!user) return false;
  var div = String(user.divisi || "").toLowerCase();
  var name = String(user.namaSls || "").toLowerCase();
  var code = String(user.kdSls || "").trim();
  if (code === "1005") return true;
  return div.indexOf("manager") !== -1 || div.indexOf("mgr") !== -1 ||
    div.indexOf("admin") !== -1 || div.indexOf("ho") !== -1 || div.indexOf("all") !== -1 ||
    name.indexOf("manager") !== -1 || name.indexOf("admin") !== -1;
}

function berandaGetAssName_(user) {
  if (!user) return "";
  var code = String(user.kdSls || "").trim();
  if (BERANDA_ASSDA_CODES[code]) return BERANDA_ASSDA_CODES[code];
  var nameUpper = String(user.namaSls || "").trim().toUpperCase();
  if (!nameUpper) return "";
  var keys = Object.keys(LAPORAN_ASSDA_BACKEND);
  for (var i = 0; i < keys.length; i++) {
    if (keys[i].toUpperCase() === nameUpper) return keys[i];
  }
  for (var j = 0; j < keys.length; j++) {
    var k = keys[j].toUpperCase();
    if (nameUpper.indexOf(k) !== -1 || k.indexOf(nameUpper) !== -1) return keys[j];
  }
  return "";
}

function berandaIsAssUser_(user) {
  if (!user) return false;
  var div = String(user.divisi || "").toLowerCase();
  var nameUpper = String(user.namaSls || "").trim().toUpperCase();
  return !!berandaGetAssName_(user) ||
    div.indexOf("supervisor") !== -1 || div.indexOf("spv") !== -1 ||
    div.indexOf("assda") !== -1 || nameUpper.indexOf("ASSDA") === 0;
}

function berandaRowMatchesUser_(kodeVal, namaVal, user) {
  if (!user) return false;
  var uk = berandaNorm_(user.kdSls);
  var un = berandaNorm_(user.namaSls);
  var k = berandaNorm_(kodeVal);
  var n = berandaNorm_(namaVal);
  if (uk && k && uk === k) return true;
  if (uk && n && n.indexOf(uk) !== -1) return true;
  if (un && n && berandaNamesMatch_(namaVal, user.namaSls)) return true;
  return false;
}

function berandaRowMatchesTeam_(kodeVal, namaVal, team) {
  if (!team || !team.length) return false;
  var k = berandaNorm_(kodeVal);
  var n = berandaNorm_(namaVal);
  for (var i = 0; i < team.length; i++) {
    var member = team[i];
    var t = berandaNorm_(member);
    if (!t) continue;
    if (k && t === k) return true;
    if (n && berandaNamesMatch_(namaVal, member)) return true;
  }
  return false;
}

function berandaInScope_(kode, nama, info) {
  if (!info) return false;
  if (info.role === "manager") return true;
  if (info.role === "ass") {
    return berandaRowMatchesTeam_(kode, nama, info.team) ||
      berandaRowMatchesUser_(kode, nama, info.user);
  }
  return berandaRowMatchesUser_(kode, nama, info.user);
}

function getBerandaRoleInfo_(user) {
  user = user || {};
  if (berandaIsManager_(user)) {
    return { role: "manager", scopeLabel: "Semua Salesman", team: [], assName: "", user: user };
  }
  if (berandaIsAssUser_(user)) {
    var assName = berandaGetAssName_(user);
    var team = (assName && LAPORAN_ASSDA_BACKEND[assName]) ? (LAPORAN_ASSDA_BACKEND[assName].salesman || []) : [];
    return {
      role: "ass",
      scopeLabel: assName ? ("Tim " + assName) : "Tim Anda",
      team: team,
      assName: assName,
      user: user
    };
  }
  return {
    role: "salesman",
    scopeLabel: String(user.namaSls || user.kdSls || "Saya"),
    team: [],
    assName: "",
    user: user
  };
}

function berandaParsePercent_(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value === "number") return isFinite(value) ? value : 0;
  var raw = String(value).trim();
  if (!raw) return 0;
  var hasPct = raw.indexOf("%") !== -1;
  var num = parseLoyaltiNumber_(raw);
  if (!isFinite(num) || isNaN(num)) return 0;
  if (hasPct) return num;
  if (Math.abs(num) <= 1.5) return num * 100;
  return num;
}

function berandaParseLoyaltiReal_(value) {
  if (typeof value === "number") return isFinite(value) ? value : 0;
  var raw = String(value === undefined || value === null ? "" : value).trim();
  if (!raw) return 0;
  var num = parseLoyaltiNumber_(raw);
  if (!isFinite(num) || isNaN(num)) return 0;
  if (raw.indexOf("%") !== -1) return num / 100;
  return num;
}

function berandaPad2_(value) {
  var s = String(value === undefined || value === null ? "" : value);
  return s.length >= 2 ? s : ("0" + s);
}

function berandaSortKey_(value) {
  var s = String(value === undefined || value === null ? "" : value).trim();
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return "0000-00-00 00:00:00";
  return m[1] + "-" + m[2] + "-" + m[3] + " " + berandaPad2_(m[4] || "0") + ":" + (m[5] || "00") + ":" + (m[6] || "00");
}

function berandaTanggalIndo_(now) {
  var d = new Date(now.getTime() + (7 * 60 * 60 * 1000));
  var hariList = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
  var bulanList = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
  return {
    hari: hariList[d.getUTCDay()],
    tanggal: d.getUTCDate() + " " + bulanList[d.getUTCMonth()] + " " + d.getUTCFullYear()
  };
}

function berandaClassifyStatus_(status) {
  var s = String(status || "").toUpperCase();
  if (s.indexOf("MENUNGGU") !== -1) return "pending";
  if (s.indexOf("DITOLAK") !== -1) return "rejected";
  if (s.indexOf("TERVALIDASI") !== -1 || s.indexOf("DISETUJUI") !== -1 || s.indexOf("VALID") !== -1) return "validated";
  return "other";
}

/* ---------------------- SCORECARD ---------------------- */

function getBerandaScorecard_(info) {
  var sheet = berandaGetSheet_(BERANDA_SCORECARD_SS_ID, "1339176422");
  var data = sheet.getDataRange().getDisplayValues();
  if (data.length < 5) {
    return { available: false, message: "Data Scorecard masih kosong." };
  }

  var metrics = BERANDA_SCORECARD_METRICS;
  var people = [];

  for (var r = 4; r < data.length; r++) {
    var row = data[r] || [];
    var kode = berandaCell_(row, 1);
    var nama = berandaCell_(row, 2);
    if (!kode || !nama) continue;
    if (/^100[1-6]$/.test(kode)) continue; // baris agregat ASS

    var metricVals = {};
    var sum = 0;
    for (var m = 0; m < metrics.length; m++) {
      var pct = berandaParsePercent_(row[metrics[m].col]);
      metricVals[metrics[m].key] = berandaRound_(pct, 2);
      sum += pct;
    }
    var composite = metrics.length ? (sum / metrics.length) : 0;
    people.push({
      kode: kode,
      nama: nama,
      area: berandaCell_(row, 0).replace(/^PMA\s+/i, ""),
      ass: berandaCell_(row, 3),
      composite: berandaRound_(composite, 1),
      metrics: metricVals
    });
  }

  people.sort(function(a, b) { return b.composite - a.composite; });
  for (var p = 0; p < people.length; p++) people[p].rank = p + 1;

  var scoped = people.filter(function(item) {
    return berandaInScope_(item.kode, item.nama, info);
  });

  var avgSum = 0;
  var metricAvg = {};
  metrics.forEach(function(metric) { metricAvg[metric.key] = 0; });

  scoped.forEach(function(item) {
    avgSum += item.composite;
    metrics.forEach(function(metric) {
      metricAvg[metric.key] += (item.metrics[metric.key] || 0);
    });
  });

  if (scoped.length) {
    metrics.forEach(function(metric) {
      metricAvg[metric.key] = berandaRound_(metricAvg[metric.key] / scoped.length, 2);
    });
  }

  var topByMetric = metrics.map(function(metric) {
    var best = null;
    scoped.forEach(function(item) {
      var v = item.metrics[metric.key] || 0;
      if (!best || v > best.value) {
        best = {
          key: metric.key,
          label: metric.label,
          value: berandaRound_(v, 2),
          nama: item.nama,
          kode: item.kode
        };
      }
    });
    return best || { key: metric.key, label: metric.label, value: 0, nama: "-", kode: "" };
  });

  var top = scoped.slice(0, 5).map(function(item) {
    return {
      rank: item.rank,
      kode: item.kode,
      nama: item.nama,
      area: item.area,
      ass: item.ass,
      composite: item.composite,
      metrics: item.metrics
    };
  });

  var allAvgSum = 0;
  people.forEach(function(item) { allAvgSum += item.composite; });
  var avgCompositeAll = people.length ? berandaRound_(allAvgSum / people.length, 1) : 0;
  var topSalesmanAll = people.length
    ? { kode: people[0].kode, nama: people[0].nama, composite: people[0].composite }
    : null;

  return {
    available: true,
    sourceUpdate: berandaCell_((data[1] || []), 2),
    totalSalesmenAll: people.length,
    totalSalesmen: scoped.length,
    avgComposite: scoped.length ? berandaRound_(avgSum / scoped.length, 1) : 0,
    avgCompositeAll: avgCompositeAll,
    topSalesmanAll: topSalesmanAll,
    metrics: metrics.map(function(metric) {
      return { key: metric.key, label: metric.label, avg: metricAvg[metric.key] };
    }),
    topByMetric: topByMetric,
    top: top,
    me: (info.role === "salesman" && scoped.length) ? scoped[0] : null
  };
}

/* ---------------------- LOYALTI (MONITORING) ---------------------- */

function getBerandaLoyaltiRecords_(forceRefresh) {
  var cache = null;
  try { cache = CacheService.getScriptCache(); } catch (cacheErr) { cache = null; }

  if (cache && !forceRefresh) {
    try {
      var cached = cache.get(BERANDA_LOYALTI_CACHE_KEY);
      if (cached) {
        var parsed = JSON.parse(cached);
        if (parsed && parsed.length !== undefined) return parsed;
      }
    } catch (parseErr) {}
  }

  // Baca Monitoring Loyalti hanya untuk baris 4 area yang dipakai
  // (kolom A–B + G–AE; filter area di kolom G lewat rowFilterColumn).
  var monCfg = LOYALTI_DATA_SOURCES.monitoring;
  var source = readLoyaltiSource_({
    ssId: monCfg.ssId,
    gid: monCfg.gid,
    headerRow: monCfg.headerRow,
    columnRanges: monCfg.columnRanges,
    rowFilterColumn: monCfg.rowFilterColumn,
    rowFilterValues: monCfg.rowFilterValues
  });

  var records = [];
  var sourceRows = source.rows || [];

  for (var i = 0; i < sourceRows.length; i++) {
    // cells: [A KODE SALES, B NAMA SALES, G AREA, H KODE OUTLET, I NAMA OUTLET,
    //         J STATUS, K TARGET, L KELAS, M Real, N %]
    var c = sourceRows[i].cells || [];
    var kodeOutlet = berandaCell_(c, 3);
    if (!kodeOutlet) continue;

    var area = berandaCell_(c, 2).toUpperCase().replace(/\s+/g, " ").trim();
    if (BERANDA_LOYALTI_ALLOWED_AREAS.indexOf(area) === -1) continue;

    var kodeSales = berandaCell_(c, 0);
    var namaSales = berandaCell_(c, 1);
    if (!kodeSales && !namaSales) continue;

    var target = parseLoyaltiNumber_(c[6]) / 1000000;
    var real = berandaParseLoyaltiReal_(c[8]) / 1000000;
    var pct = target > 0 ? (real / target) * 100 : berandaParsePercent_(c[9]);

    records.push({
      kodeSales: kodeSales,
      namaSales: namaSales,
      area: area,
      kodeOutlet: kodeOutlet,
      namaOutlet: berandaCell_(c, 4),
      kelas: berandaCell_(c, 7),
      target: berandaRound_(target, 2),
      real: berandaRound_(real, 2),
      pct: berandaRound_(pct, 2)
    });
  }

  if (cache) {
    try { cache.put(BERANDA_LOYALTI_CACHE_KEY, JSON.stringify(records), 300); } catch (putErr) {}
  }
  return records;
}

function getBerandaLoyalti_(info, forceRefresh) {
  var records = getBerandaLoyaltiRecords_(forceRefresh);
  var scope = info || {};
  var user = scope.user || {};
  var userArea = berandaNorm_(user.depo);

  var scoped = records.filter(function(rec) {
    if (scope.role === "manager") return true;
    if (rec.kodeSales || rec.namaSales) return berandaInScope_(rec.kodeSales, rec.namaSales, scope);
    return !!userArea && berandaNorm_(rec.area) === userArea;
  });

  var totalTarget = 0;
  var totalReal = 0;
  var achieved = 0;
  var areaMap = {};
  var salesMap = {};

  scoped.forEach(function(rec) {
    totalTarget += rec.target;
    totalReal += rec.real;
    if (rec.pct >= 100) achieved++;

    var areaKey = rec.area || "-";
    if (!areaMap[areaKey]) {
      areaMap[areaKey] = { area: areaKey, stores: 0, target: 0, real: 0, achieved: 0 };
    }
    var a = areaMap[areaKey];
    a.stores++;
    a.target += rec.target;
    a.real += rec.real;
    if (rec.pct >= 100) a.achieved++;

    var salesKey = berandaNorm_(rec.namaSales) || "TANPA NAMA";
    if (!salesMap[salesKey]) {
      salesMap[salesKey] = { nama: rec.namaSales || "Tanpa Nama", area: rec.area, stores: 0, target: 0, real: 0, achieved: 0 };
    }
    var s = salesMap[salesKey];
    s.stores++;
    s.target += rec.target;
    s.real += rec.real;
    if (rec.pct >= 100) s.achieved++;
  });

  function compactStore(rec) {
    return {
      kodeOutlet: rec.kodeOutlet,
      namaOutlet: rec.namaOutlet,
      namaSales: rec.namaSales,
      area: rec.area,
      kelas: rec.kelas,
      target: rec.target,
      real: rec.real,
      pct: rec.pct
    };
  }

  function finishTotals(item) {
    item.target = berandaRound_(item.target, 2);
    item.real = berandaRound_(item.real, 2);
    item.pct = item.target > 0 ? berandaRound_((item.real / item.target) * 100, 2) : 0;
    return item;
  }

  var byArea = Object.keys(areaMap).map(function(k) { return finishTotals(areaMap[k]); })
    .sort(function(a, b) { return b.real - a.real; });

  var bySales = Object.keys(salesMap).map(function(k) { return finishTotals(salesMap[k]); })
    .sort(function(a, b) { return b.real - a.real; });

  var topStores = scoped.slice().sort(function(a, b) { return b.real - a.real; })
    .slice(0, 5).map(compactStore);

  var topSales = bySales.slice(0, 5).map(function(s) {
    return { nama: s.nama, area: s.area, stores: s.stores, target: s.target, real: s.real, pct: s.pct, achieved: s.achieved };
  });

  var topPercent = scoped.filter(function(rec) { return rec.pct >= 100; })
    .sort(function(a, b) { return b.pct - a.pct; })
    .slice(0, 5).map(compactStore);

  return {
    available: true,
    totalStores: scoped.length,
    achievedStores: achieved,
    totalTarget: berandaRound_(totalTarget, 2),
    totalReal: berandaRound_(totalReal, 2),
    achievement: totalTarget > 0 ? berandaRound_((totalReal / totalTarget) * 100, 2) : 0,
    byArea: byArea,
    topStores: topStores,
    topSales: topSales,
    topPercent: topPercent
  };
}

/* ---------------------- PENGAJUAN ---------------------- */

function getBerandaPengajuan_(info) {
  var items = [];
  var recent = [];
  var seq = 0;

  function addItem(key, label, icon, color, rows) {
    var total = 0, pending = 0, validated = 0, rejected = 0, other = 0;
    rows.forEach(function(it) {
      total++;
      var kind = berandaClassifyStatus_(it.status);
      if (kind === "pending") pending++;
      else if (kind === "validated") validated++;
      else if (kind === "rejected") rejected++;
      else other++;
      recent.push({
        type: key,
        label: label,
        icon: icon,
        color: color,
        tanggal: it.tanggal || "",
        sales: it.sales || "-",
        toko: it.toko || "",
        ringkas: it.ringkas || "",
        status: it.status || "",
        statusKind: kind,
        seq: seq++
      });
    });
    items.push({
      key: key,
      label: label,
      icon: icon,
      color: color,
      total: total,
      pending: pending,
      validated: validated,
      rejected: rejected,
      other: other
    });
  }

  // 1. ABSENSI — header baris 5, data mulai baris 6.
  var abData = berandaGetSheet_(BERANDA_PENGAJUAN_SS_ID, "568054987").getDataRange().getDisplayValues();
  var abRows = [];
  for (var a = 5; a < abData.length; a++) {
    var ar = abData[a] || [];
    var kodeA = berandaCell_(ar, 3);
    var namaA = berandaCell_(ar, 4);
    if (!kodeA && !namaA) continue;
    if (!berandaInScope_(kodeA, namaA, info)) continue;
    abRows.push({
      tanggal: berandaCell_(ar, 1),
      sales: namaA || kodeA,
      toko: "",
      ringkas: berandaCell_(ar, 6) || berandaCell_(ar, 5),
      status: berandaCell_(ar, 8)
    });
  }
  addItem("absensi", "Absensi", "fa-user-check", "amber", abRows);

  // 2. BS & CN — header baris 3, hanya baris dengan TANGGAL DIAJUKAN (kolom A).
  var bsData = berandaGetSheet_(BERANDA_PENGAJUAN_SS_ID, "932209069").getDataRange().getDisplayValues();
  var bsRows = [];
  for (var b = 3; b < bsData.length; b++) {
    var br = bsData[b] || [];
    var tglB = berandaCell_(br, 0);
    if (!tglB) continue;
    var kodeB = berandaCell_(br, 19);
    var namaB = berandaCell_(br, 20);
    if (!berandaInScope_(kodeB, namaB, info)) continue;
    var jenisB = berandaCell_(br, 1);
    var alasanB = berandaCell_(br, 17) || berandaCell_(br, 16);
    bsRows.push({
      tanggal: tglB,
      sales: namaB || kodeB || "-",
      toko: berandaCell_(br, 5),
      ringkas: (jenisB ? jenisB + " • " : "") + alasanB,
      status: berandaCell_(br, 18)
    });
  }
  addItem("bscn", "BS & CN", "fa-file-invoice-dollar", "rose", bsRows);

  // 3. NOO — header baris 1, data mulai baris 2.
  var nooData = berandaGetSheet_(BERANDA_PENGAJUAN_SS_ID, "1906718403").getDataRange().getDisplayValues();
  var nooRows = [];
  for (var n = 1; n < nooData.length; n++) {
    var nr = nooData[n] || [];
    if (!berandaCell_(nr, 0) && !berandaCell_(nr, 3)) continue;
    var kodeN = berandaCell_(nr, 18);
    var namaN = berandaCell_(nr, 2);
    if (!berandaInScope_(kodeN, namaN, info)) continue;
    nooRows.push({
      tanggal: berandaCell_(nr, 0),
      sales: namaN || kodeN || "-",
      toko: berandaCell_(nr, 3),
      ringkas: [berandaCell_(nr, 11), berandaCell_(nr, 12)].filter(function(v) { return !!v; }).join(" • "),
      status: berandaCell_(nr, 17)
    });
  }
  addItem("noo", "NOO", "fa-store", "blue", nooRows);

  // 4. INACTIVE — header baris 1, data mulai baris 2.
  var inaData = berandaGetSheet_(BERANDA_PENGAJUAN_SS_ID, "0").getDataRange().getDisplayValues();
  var inaRows = [];
  for (var x = 1; x < inaData.length; x++) {
    var xr = inaData[x] || [];
    if (!berandaCell_(xr, 0) && !berandaCell_(xr, 5)) continue;
    var kodeI = berandaCell_(xr, 2);
    var namaI = berandaCell_(xr, 3);
    if (!berandaInScope_(kodeI, namaI, info)) continue;
    inaRows.push({
      tanggal: berandaCell_(xr, 0),
      sales: namaI || kodeI || "-",
      toko: berandaCell_(xr, 5),
      ringkas: berandaCell_(xr, 11),
      status: berandaCell_(xr, 13)
    });
  }
  addItem("inactive", "Inactive", "fa-store-slash", "slate", inaRows);

  recent.forEach(function(it) { it.sortKey = berandaSortKey_(it.tanggal); });
  recent.sort(function(a, b) {
    if (a.sortKey === b.sortKey) return b.seq - a.seq;
    return a.sortKey < b.sortKey ? 1 : -1;
  });

  var totalAll = 0;
  var totalPending = 0;
  items.forEach(function(it) {
    totalAll += it.total;
    totalPending += it.pending;
  });

  return {
    available: true,
    total: totalAll,
    pending: totalPending,
    items: items,
    recent: recent.slice(0, 6)
  };
}

/* ---------------------- ENTRY POINT ---------------------- */

function getBerandaData(user, forceRefresh) {
  try {
    var info = getBerandaRoleInfo_(user);
    var now = new Date();
    var tanggalIndo = berandaTanggalIndo_(now);
    var result = {
      success: true,
      generatedAt: Utilities.formatDate(now, "GMT+7", "dd/MM/yyyy HH:mm:ss"),
      tanggal: tanggalIndo.tanggal,
      hari: tanggalIndo.hari,
      role: info.role,
      scopeLabel: info.scopeLabel,
      userName: (user && (user.namaSls || user.kdSls)) || "",
      scorecard: { available: false },
      loyalti: { available: false },
      pengajuan: { available: false }
    };

    try {
      result.scorecard = getBerandaScorecard_(info);
    } catch (scErr) {
      result.scorecard = { available: false, message: "Gagal membaca Scorecard: " + scErr.message };
    }

    try {
      result.loyalti = getBerandaLoyalti_(info, !!forceRefresh);
    } catch (loyErr) {
      result.loyalti = { available: false, message: "Gagal membaca Monitoring Loyalti: " + loyErr.message };
    }

    try {
      result.pengajuan = getBerandaPengajuan_(info);
    } catch (pjErr) {
      result.pengajuan = { available: false, message: "Gagal membaca data Pengajuan: " + pjErr.message };
    }

    return result;
  } catch (err) {
    return { success: false, message: "Gagal memuat Beranda: " + err.message };
  }
}

/* ==========================================================================
   MENU STOK GUDANG & MENU INTRA BARANG
   --------------------------------------------------------------------------
   Sumber data : spreadsheet INTRA (15R9X2Uo0I3rWtcB89oUn6VxC5PAOGvDeTWlJoDdQ-SI)
   - STOK REGION (gid 472599931) : stok per depo untuk Menu Stok Gudang dan
     lookup nama/stok barang pada Menu Intra Barang.
   - FORM INTRA LPM (gid 762359207) : satu-satunya sheet form intra barang.
     Seluruh 6 blok rute dikonsolidasikan di sheet ini (blok dari FORM INTRA
     MDT & FORM INTRA MDS disalin otomatis satu kali bila belum ada).
   Akses: hanya ASS dan Manager/Admin. Input Intra Barang hanya untuk ASS;
   Manager hanya dapat melihat.
   ========================================================================== */
var INTRA_SS_ID = "15R9X2Uo0I3rWtcB89oUn6VxC5PAOGvDeTWlJoDdQ-SI";
var STOK_REGION_GID = "472599931";
var STOK_REGION_HEADER_ROW = 7;
var STOK_REGION_DATA_START = 9;
var STOK_REGION_MIN_COLS = 18;
var STOK_REGION_CACHE_TTL_SECONDS = 120;
var INTRA_CACHE_TTL_SECONDS = 60;
var INTRA_KETERANGAN_OPTIONS = [
  "BARANG OOS",
  "PEMERATAAN STOCK",
  "BARANG NEAR ED",
  "PERMINTAAN PARETO / PUSH OMSET",
  "STOCK MENIPIS",
  "LAIN LAIN"
];
// Semua form intra barang dikonsolidasikan dalam SATU sheet: FORM INTRA LPM.
// missingDepot dipakai untuk sel Asal/Tujuan yang kosong/#N/A (fallback MDT).
var INTRA_SHEETS = [
  { key: "LPM", name: "FORM INTRA LPM", gid: "762359207", missingDepot: "MDT" }
];
// Sheet lama hanya dipakai sebagai sumber migrasi satu kali (tidak dibaca lagi
// setelah semua blok rute ada di FORM INTRA LPM).
var INTRA_LEGACY_SHEETS = [
  { key: "MDT", name: "FORM INTRA MDT", gid: "1816502299", missingDepot: "" },
  { key: "MDS", name: "FORM INTRA MDS", gid: "1908357985", missingDepot: "MDT" }
];
var INTRA_EXPECTED_ROUTES = ["LPM|MDT", "MDT|LPM", "MDT|TJM", "TJM|MDT", "TJM|LPM", "LPM|TJM"];
// Kapasitas baris data tiap rute pada template form (untuk membuat ulang blok
// yang sheet lamanya sudah dihapus).
var INTRA_ROUTE_CAPACITIES = {
  "LPM|MDT": 14,
  "MDT|LPM": 17,
  "MDT|TJM": 14,
  "TJM|MDT": 29,
  "TJM|LPM": 14,
  "LPM|TJM": 17
};

function canAccessGudangMenuRole_(user) {
  return berandaIsManager_(user) || berandaIsAssUser_(user);
}

function canInputIntraBarangRole_(user) {
  if (!user) return false;
  if (berandaIsManager_(user)) return false;
  return berandaIsAssUser_(user);
}

function intraNormKode_(value) {
  var s = String(value === undefined || value === null ? "" : value).trim();
  if (!s) return "";
  // Nilai numeric dari sheet bisa tampil "300141.0" / "300141".
  if (/^\d+\.0+$/.test(s)) s = s.substring(0, s.indexOf("."));
  return s.replace(/\s+/g, "");
}

function intraToNumber_(value) {
  if (typeof value === "number") return isFinite(value) ? value : 0;
  var s = String(value === undefined || value === null ? "" : value).trim();
  if (!s) return 0;
  if (s.indexOf(",") !== -1 && s.indexOf(".") === -1) {
    s = s.replace(",", ".");
  } else {
    s = s.replace(/,/g, "");
  }
  var n = Number(s);
  return isFinite(n) ? n : 0;
}

function intraFormatTanggal_(dateVal, fallback) {
  if (Object.prototype.toString.call(dateVal) === "[object Date]" && !isNaN(dateVal.getTime())) {
    try {
      return Utilities.formatDate(dateVal, "GMT+7", "dd/MM/yyyy");
    } catch (e) {}
  }
  var s = String(dateVal === undefined || dateVal === null ? "" : dateVal).trim();
  if (s) return s;
  return String(fallback || "").trim();
}

function getStokRegionSource_(forceRefresh) {
  var cacheKey = laporanCacheKey_("gudang", "stok_region_v1");
  if (!forceRefresh) {
    var cached = laporanCacheGet_(cacheKey);
    if (cached && cached.headers && cached.rows) return cached;
  }

  var sheet = laporanGetSheetByGid_(INTRA_SS_ID, STOK_REGION_GID);
  var lastRow = sheet.getLastRow();
  var endRow = Math.min(Math.max(lastRow, STOK_REGION_DATA_START), 720);
  var headerRow = STOK_REGION_HEADER_ROW;
  var dataStart = STOK_REGION_DATA_START;
  var numRows = endRow - headerRow + 1;
  var numCols = Math.min(Math.max(sheet.getLastColumn(), STOK_REGION_MIN_COLS), 30);

  var data = sheet.getRange(headerRow, 1, numRows, numCols).getDisplayValues();
  var meta = sheet.getRange(1, 1, 6, 8).getDisplayValues();
  var headers = (data[0] || []).slice(0, numCols).map(function(h) { return String(h === undefined || h === null ? "" : h).trim(); });
  // Buang kolom header kosong di ujung kanan.
  while (headers.length > 3 && !headers[headers.length - 1]) headers.pop();
  var depots = headers.slice(3).filter(function(h) { return !!h; });
  var cols = depots.length + 3;

  var rows = [];
  for (var r = dataStart - headerRow; r < data.length; r++) {
    var raw = data[r] || [];
    var code = intraNormKode_(raw[0]);
    if (!code) continue;
    var rawCode = String(raw[0] === undefined || raw[0] === null ? "" : raw[0]).trim();
    if (/^TOTAL\b/i.test(rawCode)) continue;
    var name = String(raw[1] === undefined || raw[1] === null ? "" : raw[1]).trim();
    var kategori = String(raw[2] === undefined || raw[2] === null ? "" : raw[2]).trim();
    var row = [code, name, kategori];
    for (var c = 3; c < cols; c++) row.push(intraToNumber_(raw[c]));
    rows.push(row);
  }

  var tanggalStok = String((meta[4] && meta[4][0]) || "").trim();
  var bulanStok = String((meta[3] && meta[3][0]) || "").trim();
  var lastUpdate = "";
  if (tanggalStok) lastUpdate = "Update " + tanggalStok;
  if (bulanStok) lastUpdate += (lastUpdate ? " • " : "") + bulanStok;

  var result = {
    headers: headers,
    depots: depots,
    rows: rows,
    lastUpdate: lastUpdate || "Data STOK REGION",
    updatedAt: new Date().toISOString()
  };
  laporanCachePut_(cacheKey, result, STOK_REGION_CACHE_TTL_SECONDS);
  return result;
}

function intraProductHasStock_(product) {
  if (!product || !product.stok) return false;
  for (var d in product.stok) {
    if (Object.prototype.hasOwnProperty.call(product.stok, d) && intraToNumber_(product.stok[d]) > 0) return true;
  }
  return false;
}

function intraRowHasStock_(row) {
  if (!row) return false;
  for (var i = 3; i < row.length; i++) {
    if (intraToNumber_(row[i]) > 0) return true;
  }
  return false;
}

function intraBuildProductMap_(source) {
  var map = {};
  var products = [];
  var depots = source.depots || [];
  (source.rows || []).forEach(function(row) {
    var kode = row[0];
    var nama = row[1];
    var kategori = row[2];
    var stok = {};
    for (var d = 0; d < depots.length; d++) {
      stok[depots[d]] = row[d + 3];
    }
    var item = { kode: kode, nama: nama, kategori: kategori, stok: stok };
    map[kode] = item;
    // Produk dengan stok 0 di semua depo tidak ditampilkan/ditawarkan.
    if (intraProductHasStock_(item)) products.push(item);
  });
  return { map: map, products: products };
}

function intraParseTotalSumRange_(formula) {
  var m = String(formula || "").match(/SUM\(\s*\$?[A-Z]+\$?(\d+)\s*:\s*\$?[A-Z]+\$?(\d+)\s*\)/i);
  if (!m) return null;
  var a = Number(m[1]);
  var b = Number(m[2]);
  if (!a || !b) return null;
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/**
 * Membaca blok-blok form pada satu sheet FORM INTRA.
 * Setiap blok: baris header "KODE BRG" -> baris "ASAL/TUJUAN" -> baris rute -> data -> TOTAL.
 * Rentang baris data diambil dari formula SUM pada baris TOTAL (kolom F/D/E)
 * supaya hanya baris yang benar-benar dijumlahkan yang dipakai.
 */
function intraDiscoverBlocks_(sheet, cfg) {
  var maxRow = Math.min(Math.max(sheet.getLastRow(), 1), 1000);
  var vals = sheet.getRange(1, 1, maxRow, 8).getDisplayValues();
  var blocks = [];
  for (var r = 0; r < vals.length; r++) {
    var row = vals[r] || [];
    if (String(row[1] === undefined || row[1] === null ? "" : row[1]).trim().toUpperCase() !== "KODE BRG") continue;
    var sub = vals[r + 1] || [];
    if (String(sub[3] === undefined || sub[3] === null ? "" : sub[3]).trim().toUpperCase() !== "ASAL") continue;
    var route = vals[r + 2] || [];
    var asalMentah = String(route[3] === undefined || route[3] === null ? "" : route[3]).trim();
    var tujuanMentah = String(route[4] === undefined || route[4] === null ? "" : route[4]).trim();
    var missingUsed = false;
    var asal = asalMentah;
    var tujuan = tujuanMentah;
    if ((!asal || asal.charAt(0) === "#") && cfg.missingDepot) {
      asal = cfg.missingDepot;
      missingUsed = true;
    }
    if ((!tujuan || tujuan.charAt(0) === "#") && cfg.missingDepot) {
      tujuan = cfg.missingDepot;
      missingUsed = true;
    }

    var headerRow = r + 1; // 1-based
    var defaultStart = headerRow + 3;
    var totalRow = 0;
    for (var t = r + 3; t < vals.length; t++) {
      var tr = vals[t] || [];
      if (String(tr[1] === undefined || tr[1] === null ? "" : tr[1]).trim().toUpperCase() === "TOTAL") {
        totalRow = t + 1;
        break;
      }
    }
    var start = defaultStart;
    var end = totalRow ? totalRow - 1 : defaultStart - 1;
    if (totalRow) {
      var formulas = sheet.getRange(totalRow, 4, 1, 3).getFormulas()[0] || [];
      var parsed = intraParseTotalSumRange_(formulas[2]) || intraParseTotalSumRange_(formulas[0]) || intraParseTotalSumRange_(formulas[1]);
      if (parsed) {
        start = Math.max(defaultStart, parsed.start);
        end = Math.min(totalRow - 1, parsed.end);
      }
    }
    if (end < start) {
      start = defaultStart;
      end = totalRow ? totalRow - 1 : defaultStart - 1;
    }
    if (end < start) continue;

    blocks.push({
      sheetKey: cfg.key,
      sheetName: cfg.name,
      gid: cfg.gid,
      blockIndex: blocks.length,
      headerRow: headerRow,
      totalRow: totalRow,
      start: start,
      end: end,
      asal: asal.toUpperCase(),
      tujuan: tujuan.toUpperCase(),
      asalMentah: asalMentah,
      tujuanMentah: tujuanMentah,
      missingDepotUsed: missingUsed
    });
  }
  return blocks;
}

function intraRouteKey_(asal, tujuan) {
  return String(asal || "").toUpperCase() + "|" + String(tujuan || "").toUpperCase();
}

function intraMissingExpectedRoutes_(blocks) {
  var have = {};
  (blocks || []).forEach(function(b) { have[intraRouteKey_(b.asal, b.tujuan)] = true; });
  return INTRA_EXPECTED_ROUTES.filter(function(k) { return !have[k]; });
}

/**
 * Menyalin satu blok form (helper row + header + subheader + rute + data + TOTAL)
 * dari sheet lama ke sheet FORM INTRA LPM. Format, merge, dan lebar kolom ikut
 * tersalin lewat copyTo; rumus Nama/Stok/TOTAL ditulis ulang agar referensinya
 * tepat di posisi baru.
 */
function intraRewriteBlockFormulas_(sheet, newTop, newHeader, newStart, newEnd, newTotal, asal, tujuan) {
  var newRoute = newHeader + 2;
  // Rute ditulis eksplisit (blok MDS di sheet lama punya sel Asal kosong).
  sheet.getRange(newRoute, 4, 1, 3).setValues([[asal, tujuan, "=E" + newRoute]]);
  // Helper lookup indeks kolom depo di baris atas header.
  sheet.getRange(newTop, 4, 1, 2).setFormulas([[
    '=IFERROR(VLOOKUP(D' + newRoute + ',$M$15:$N$25,2,0),"")',
    '=IFERROR(VLOOKUP(E' + newRoute + ',$M$15:$N$25,2,0),"")'
  ]]);
  // Rumus Nama Barang & Stock As Is (Asal/Tujuan) mengikuti PVT STOCK REGION.
  var formulaStart = newHeader + 3;
  var formulaCount = newTotal - formulaStart;
  if (formulaCount > 0) {
    var cForms = [], dForms = [], eForms = [];
    for (var i = 0; i < formulaCount; i++) {
      var rowNo = formulaStart + i;
      cForms.push(['=IFERROR(VLOOKUP($B' + rowNo + ",'PVT STOCK REGION'!$C$5:$O$424,2,0),\"\")"]);
      dForms.push(['=IFERROR(VLOOKUP($B' + rowNo + ",'PVT STOCK REGION'!$C$5:$O$424,D$" + newTop + ',0),"")']);
      eForms.push(['=IFERROR(VLOOKUP($B' + rowNo + ",'PVT STOCK REGION'!$C$5:$O$424,E$" + newTop + ',0),"")']);
    }
    sheet.getRange(formulaStart, 3, formulaCount, 1).setFormulas(cForms);
    sheet.getRange(formulaStart, 4, formulaCount, 1).setFormulas(dForms);
    sheet.getRange(formulaStart, 5, formulaCount, 1).setFormulas(eForms);
  }
  // TOTAL mengikuti rentang data blok.
  if (newTotal >= newStart) {
    sheet.getRange(newTotal, 4, 1, 3).setFormulas([[
      '=SUM(D' + newStart + ':D' + newEnd + ')',
      '=SUM(E' + newStart + ':E' + newEnd + ')',
      '=SUM(F' + newStart + ':F' + newEnd + ')'
    ]]);
  }
}

function intraCopyBlockToSheet_(sourceSheet, sb, targetSheet, targetTop) {
  var topRow = sb.headerRow - 1;
  if (topRow < 1) topRow = sb.headerRow;
  var bottomRow = sb.totalRow || (sb.end + 1);
  if (bottomRow < sb.end) bottomRow = sb.end;
  var rowCount = bottomRow - topRow + 1;
  if (rowCount < 1) return null;

  sourceSheet.getRange(topRow, 1, rowCount, 8).copyTo(targetSheet.getRange(targetTop, 1, rowCount, 8));

  var delta = targetTop - topRow;
  var newHeader = sb.headerRow + delta;
  var newTop = topRow + delta;
  var newStart = sb.start + delta;
  var newEnd = sb.end + delta;
  var newTotal = bottomRow + delta;
  intraRewriteBlockFormulas_(targetSheet, newTop, newHeader, newStart, newEnd, newTotal, sb.asal, sb.tujuan);
  return {
    headerRow: newHeader,
    routeRow: newHeader + 2,
    start: newStart,
    end: newEnd,
    totalRow: newTotal
  };
}

/**
 * Membuat blok rute yang hilang dari blok template yang sudah ada di FORM INTRA
 * LPM (format, merge, helper, dan baris TOTAL ikut tersalin). Dipakai bila
 * sheet lama FORM INTRA MDT / MDS sudah tidak ada lagi.
 */
function intraCreateBlockFromTemplate_(targetSheet, templateBlock, targetTop, asal, tujuan, capacity) {
  var topRow = templateBlock.headerRow - 1;
  if (topRow < 1) topRow = templateBlock.headerRow;
  var bottomRow = templateBlock.totalRow || (templateBlock.end + 1);
  var rowCount = bottomRow - topRow + 1;
  if (rowCount < 1) return null;

  targetSheet.getRange(topRow, 1, rowCount, 8).copyTo(targetSheet.getRange(targetTop, 1, rowCount, 8));

  var delta = targetTop - topRow;
  var newHeader = templateBlock.headerRow + delta;
  var newTop = topRow + delta;
  var newStart = newHeader + 3;
  var newEnd = newStart + Math.max(1, capacity) - 1;
  var newTotal = bottomRow + delta;
  if (newEnd >= newTotal) return null;
  // Blok hasil buat ulang harus kosong (jangan menyalin data dari blok template).
  var blankCount = newTotal - newStart;
  if (blankCount > 0) {
    var blanks = [];
    for (var br = 0; br < blankCount; br++) blanks.push(["", "", "", "", "", "", ""]);
    targetSheet.getRange(newStart, 2, blankCount, 7).setValues(blanks);
  }
  intraRewriteBlockFormulas_(targetSheet, newTop, newHeader, newStart, newEnd, newTotal, asal, tujuan);
  return {
    headerRow: newHeader,
    routeRow: newHeader + 2,
    start: newStart,
    end: newEnd,
    totalRow: newTotal
  };
}

/**
 * Memastikan keenam blok rute ada di FORM INTRA LPM. Bila belum, blok yang
 * belum ada disalin dari FORM INTRA MDT / FORM INTRA MDS (migrasi sekali jalan).
 */
function intraEnsureConsolidatedLpm_() {
  var targetCfg = INTRA_SHEETS[0];
  var targetSheet = laporanGetSheetByGid_(INTRA_SS_ID, targetCfg.gid);
  if (!targetSheet) return false;
  var before = intraDiscoverBlocks_(targetSheet, targetCfg);
  if (!intraMissingExpectedRoutes_(before).length) return true;

  var lock = null;
  var locked = false;
  try {
    lock = LockService.getScriptLock();
    lock.waitLock(20000);
    locked = true;
  } catch (e) {
    lock = null;
  }
  try {
    // Baca ulang setelah lock untuk mencegah duplikasi blok.
    var targetBlocks = intraDiscoverBlocks_(targetSheet, targetCfg);
    var missing = intraMissingExpectedRoutes_(targetBlocks);
    if (!missing.length) return true;

    // C4 (Tanggal) jadikan mandiri bila masih mereferensi sheet form lama.
    try {
      var c4Cell = targetSheet.getRange("C4");
      var c4Formula = typeof c4Cell.getFormula === "function" ? String(c4Cell.getFormula() || "") : "";
      if (/FORM INTRA/i.test(c4Formula)) targetSheet.getRange("C4").setFormula("=NOW()");
    } catch (eC4) {}

    for (var l = 0; l < INTRA_LEGACY_SHEETS.length && missing.length; l++) {
      var legacyCfg = INTRA_LEGACY_SHEETS[l];
      var legacySheet = null;
      try { legacySheet = laporanGetSheetByGid_(INTRA_SS_ID, legacyCfg.gid); } catch (eLegacy) { legacySheet = null; }
      if (!legacySheet) continue;
      var legacyBlocks = intraDiscoverBlocks_(legacySheet, legacyCfg);
      for (var b = 0; b < legacyBlocks.length && missing.length; b++) {
        var sb = legacyBlocks[b];
        var key = intraRouteKey_(sb.asal, sb.tujuan);
        if (missing.indexOf(key) === -1) continue;
        var nextTop = Math.max(targetSheet.getLastRow(), 76) + 3;
        var placed = intraCopyBlockToSheet_(legacySheet, sb, targetSheet, nextTop);
        if (!placed) continue;
        missing = missing.filter(function(k) { return k !== key; });
      }
    }

    // Fallback: bila sheet lama sudah dihapus, buat ulang blok yang belum ada
    // dari blok template yang tersedia di FORM INTRA LPM (tanpa data lama).
    if (missing.length) {
      var available = intraDiscoverBlocks_(targetSheet, targetCfg);
      var missingList = missing.slice();
      for (var mi = 0; mi < missingList.length; mi++) {
        var mKey = missingList[mi];
        var parts = mKey.split("|");
        var mAsal = parts[0], mTujuan = parts[1];
        var wantCap = INTRA_ROUTE_CAPACITIES[mKey] || 14;
        var template = null;
        for (var ti = 0; ti < available.length; ti++) {
          var cap = available[ti].end - available[ti].start + 1;
          if (cap < wantCap) continue;
          if (!template) { template = available[ti]; continue; }
          var tCap = template.end - template.start + 1;
          if (cap === wantCap || (tCap !== wantCap && cap < tCap)) template = available[ti];
        }
        if (!template) continue;
        var nextTopNow = Math.max(targetSheet.getLastRow(), 76) + 3;
        var made = intraCreateBlockFromTemplate_(targetSheet, template, nextTopNow, mAsal, mTujuan, wantCap);
        if (!made) continue;
        available.push({
          sheetKey: targetCfg.key,
          sheetName: targetCfg.name,
          headerRow: made.headerRow,
          totalRow: made.totalRow,
          start: made.start,
          end: made.end,
          asal: mAsal,
          tujuan: mTujuan
        });
        missing = missing.filter(function(k) { return k !== mKey; });
      }
    }
    return missing.length === 0;
  } finally {
    if (locked && lock) {
      try { lock.releaseLock(); } catch (eRelease) {}
    }
  }
}

// Fungsi bantuan manual (bisa dijalankan dari editor Apps Script) untuk
// mengonsolidasikan blok FORM INTRA MDT/MDS ke FORM INTRA LPM.
function konsolidasiFormIntraKeLpm() {
  try {
    var targetCfg = INTRA_SHEETS[0];
    var targetSheet = laporanGetSheetByGid_(INTRA_SS_ID, targetCfg.gid);
    if (!targetSheet) return { success: false, message: "Sheet " + targetCfg.name + " tidak ditemukan." };
    intraEnsureConsolidatedLpm_();
    laporanInvalidateDataCaches_(["intra"]);
    var blocks = intraDiscoverBlocks_(targetSheet, targetCfg);
    var missing = intraMissingExpectedRoutes_(blocks);
    return {
      success: missing.length === 0,
      sheet: targetCfg.name,
      blocks: blocks.length,
      routes: blocks.map(function(b) { return b.asal + " → " + b.tujuan + " (baris " + b.start + "–" + b.end + ")"; }),
      missingRoutes: missing,
      message: missing.length === 0
        ? "Semua blok form Intra Barang sudah terkumpul di " + targetCfg.name + "."
        : "Masih ada rute yang belum memiliki blok di " + targetCfg.name + ": " + missing.join(", ")
    };
  } catch (err) {
    return { success: false, message: "Gagal konsolidasi form Intra: " + (err && err.message ? err.message : err) };
  }
}

function intraReadAllData_() {
  // Migrasi blok dari sheet lama tidak boleh menggagalkan pembacaan data.
  try { intraEnsureConsolidatedLpm_(); } catch (eConsolidate) {}
  var source = getStokRegionSource_(false);
  var built = intraBuildProductMap_(source);
  var productMap = built.map;
  var todayStr = "";
  try { todayStr = Utilities.formatDate(new Date(), "GMT+7", "dd/MM/yyyy"); } catch (e) { todayStr = ""; }

  var routes = [];
  var entries = [];
  INTRA_SHEETS.forEach(function(cfg) {
    var sheet = laporanGetSheetByGid_(INTRA_SS_ID, cfg.gid);
    var blocks = intraDiscoverBlocks_(sheet, cfg);
    if (!blocks.length) return;
    var c4Value = sheet.getRange("C4").getValue();
    var blocksByIndex = {};
    blocks.forEach(function(b) { blocksByIndex[b.blockIndex] = b; });

    // Baca area B..H sekaligus per blok; kolom C/D/E tidak diubah.
    blocks.forEach(function(b) {
      var tanggal = intraFormatTanggal_(c4Value, "");
      var count = b.end - b.start + 1;
      var area = sheet.getRange(b.start, 2, count, 7).getDisplayValues();
      for (var i = 0; i < area.length; i++) {
        var row = area[i] || [];
        var kode = intraNormKode_(row[0]);
        if (!kode) continue;
        var product = productMap[kode];
        var qtyNum = intraToNumber_(row[4]);
        var stokAsal = product && product.stok && b.asal && product.stok[b.asal] !== undefined ? product.stok[b.asal] : "";
        var stokTujuan = product && product.stok && b.tujuan && product.stok[b.tujuan] !== undefined ? product.stok[b.tujuan] : "";
        entries.push({
          id: b.sheetKey + ":" + (b.start + i),
          sheetKey: b.sheetKey,
          sheetName: b.sheetName,
          sheetRow: b.start + i,
          tanggal: tanggal,
          asal: b.asal,
          tujuan: b.tujuan,
          kode: kode,
          nama: (product && product.nama) ? product.nama : String(row[1] === undefined || row[1] === null ? "" : row[1]).trim(),
          stockAsal: stokAsal,
          stockTujuan: stokTujuan,
          qty: qtyNum,
          qtyText: String(row[4] === undefined || row[4] === null ? "" : row[4]).trim(),
          ket1: String(row[5] === undefined || row[5] === null ? "" : row[5]).trim(),
          ket2: String(row[6] === undefined || row[6] === null ? "" : row[6]).trim()
        });
      }
      if (b.asal && b.tujuan) {
        routes.push({
          sheetKey: b.sheetKey,
          sheetName: b.sheetName,
          asal: b.asal,
          tujuan: b.tujuan,
          label: b.asal + " → " + b.tujuan,
          headerRow: b.headerRow,
          totalRow: b.totalRow,
          start: b.start,
          end: b.end,
          capacity: b.end - b.start + 1
        });
      }
    });
  });

  return {
    success: true,
    configured: true,
    sourceName: "STOK REGION",
    sheets: INTRA_SHEETS.map(function(c) { return c.name; }),
    depots: source.depots || [],
    routes: routes,
    entries: entries,
    products: built.products,
    keteranganOptions: INTRA_KETERANGAN_OPTIONS.slice(),
    lastUpdate: source.lastUpdate || "Data Intra Barang",
    tanggalHariIni: todayStr
  };
}

function getStokGudangData(user, forceRefresh) {
  try {
    if (!canAccessGudangMenuRole_(user)) {
      return {
        success: false,
        configured: false,
        headers: [],
        depots: [],
        rows: [],
        message: "Menu Stok Gudang hanya dapat diakses oleh ASS dan Manager."
      };
    }
    var src = getStokRegionSource_(!!forceRefresh);
    return {
      success: true,
      configured: true,
      sourceName: "STOK REGION",
      headers: src.headers,
      depots: src.depots,
      rows: (src.rows || []).filter(intraRowHasStock_),
      lastUpdate: src.lastUpdate,
      generatedAt: new Date().toISOString()
    };
  } catch (err) {
    return {
      success: false,
      configured: false,
      headers: [],
      depots: [],
      rows: [],
      message: "Gagal memuat Stok Gudang: " + (err && err.message ? err.message : err)
    };
  }
}

function getIntraBarangData(user, forceRefresh) {
  try {
    if (!canAccessGudangMenuRole_(user)) {
      return {
        success: false,
        configured: false,
        routes: [],
        entries: [],
        products: [],
        depots: [],
        keteranganOptions: [],
        message: "Menu Intra Barang hanya dapat diakses oleh ASS dan Manager."
      };
    }
    var cacheKey = laporanCacheKey_("intra", "data_v4");
    if (!forceRefresh) {
      var cached = laporanCacheGet_(cacheKey);
      if (cached && cached.success) return cached;
    }
    var data = intraReadAllData_();
    laporanCachePut_(cacheKey, data, INTRA_CACHE_TTL_SECONDS);
    return data;
  } catch (err) {
    return {
      success: false,
      configured: false,
      routes: [],
      entries: [],
      products: [],
      depots: [],
      keteranganOptions: [],
      message: "Gagal memuat Intra Barang: " + (err && err.message ? err.message : err)
    };
  }
}

function simpanIntraBarang(payload) {
  var lock = null;
  try {
    payload = payload || {};
    var user = payload.user || null;
    if (!canInputIntraBarangRole_(user)) {
      return {
        success: false,
        message: berandaIsManager_(user)
          ? "Manager hanya dapat melihat data Intra Barang dan tidak dapat melakukan input."
          : "Hanya ASS yang dapat melakukan input Intra Barang."
      };
    }

    var asal = String(payload.asal || "").trim().toUpperCase();
    var tujuan = String(payload.tujuan || "").trim().toUpperCase();
    if (!asal || !tujuan) {
      return { success: false, message: "Asal dan Tujuan pengiriman wajib dipilih." };
    }
    var items = payload.items || [];
    if (!items.length) {
      return { success: false, message: "Tambahkan minimal satu barang sebelum menyimpan." };
    }
    if (items.length > 40) {
      return { success: false, message: "Maksimal 40 baris barang dalam satu pengiriman." };
    }

    var source = getStokRegionSource_(false);
    var built = intraBuildProductMap_(source);
    var productMap = built.map;
    var errors = [];
    var normalized = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      var lineNo = i + 1;
      var kode = intraNormKode_(it.kode);
      var product = productMap[kode];
      if (!kode) {
        errors.push("Baris " + lineNo + ": Kode Barang wajib diisi.");
      } else if (!product) {
        errors.push("Baris " + lineNo + ": Kode Barang " + kode + " tidak ditemukan di STOK REGION.");
      } else if (!intraProductHasStock_(product)) {
        errors.push("Baris " + lineNo + ": Kode Barang " + kode + " stoknya kosong di semua depo sehingga tidak dapat ditampilkan/dikirim.");
      }
      var qty = intraToNumber_(it.qty);
      if (!(qty > 0)) {
        errors.push("Baris " + lineNo + ": QTY harus lebih besar dari 0.");
      }
      var ket1Raw = String(it.ket1 === undefined || it.ket1 === null ? "" : it.ket1).trim();
      var ket1 = "";
      if (ket1Raw) {
        var matched = "";
        for (var k = 0; k < INTRA_KETERANGAN_OPTIONS.length; k++) {
          if (INTRA_KETERANGAN_OPTIONS[k].toUpperCase() === ket1Raw.toUpperCase()) {
            matched = INTRA_KETERANGAN_OPTIONS[k];
            break;
          }
        }
        if (!matched) {
          errors.push("Baris " + lineNo + ": Keterangan 1 '" + ket1Raw + "' tidak valid.");
        } else {
          ket1 = matched;
        }
      }
      var ket2 = String(it.ket2 === undefined || it.ket2 === null ? "" : it.ket2).trim();
      if (ket2.length > 120) {
        errors.push("Baris " + lineNo + ": Keterangan 2 maksimal 120 karakter.");
      }
      normalized.push({ kode: kode, qty: qty, ket1: ket1, ket2: ket2 });
    }
    if (errors.length) {
      return { success: false, message: errors.join(" "), errors: errors };
    }

    // Pastikan semua blok rute sudah terkonsolidasi di FORM INTRA LPM.
    try { intraEnsureConsolidatedLpm_(); } catch (eConsolidate) {}

    lock = LockService.getScriptLock();
    lock.waitLock(20000);

    // Cari blok target pada sheet FORM INTRA LPM (dibaca ulang setelah lock).
    var found = null;
    for (var s = 0; s < INTRA_SHEETS.length && !found; s++) {
      var cfg = INTRA_SHEETS[s];
      var sheet = laporanGetSheetByGid_(INTRA_SS_ID, cfg.gid);
      var blocks = intraDiscoverBlocks_(sheet, cfg);
      for (var b = 0; b < blocks.length; b++) {
        if (blocks[b].asal === asal && blocks[b].tujuan === tujuan) {
          found = { cfg: cfg, sheet: sheet, block: blocks[b] };
          break;
        }
      }
    }
    if (!found) {
      return {
        success: false,
        message: "Rute " + asal + " → " + tujuan + " tidak memiliki form Intra Barang yang sesuai (form tersedia: " + INTRA_SHEETS[0].name + ")."
      };
    }

    var targetSheet = found.sheet;
    var block = found.block;
    var cfgTarget = found.cfg;

    var capacity = block.end - block.start + 1;
    var bValues = targetSheet.getRange(block.start, 2, capacity, 1).getDisplayValues();
    var freeRows = [];
    for (var r = 0; r < bValues.length && freeRows.length < normalized.length; r++) {
      var cellB = String((bValues[r] && bValues[r][0]) || "").trim();
      if (!cellB) freeRows.push(block.start + r);
    }
    if (freeRows.length < normalized.length) {
      return {
        success: false,
        message: "Ruang input " + cfgTarget.name + " (" + asal + " → " + tujuan + ") hanya tersisa " +
          freeRows.length + " baris, sedangkan data yang dikirim " + normalized.length + " baris."
      };
    }

    // Blok lama (MDS): sel Asal/Tujuan kosong#N/A; lengkapi otomatis di baris
    // rute blok terkait agar formula stock dan simpan berjalan.
    if (block.missingDepotUsed && cfgTarget.missingDepot) {
      var routeRowNo = block.headerRow + 2;
      if (!block.asalMentah || block.asalMentah.charAt(0) === "#") {
        targetSheet.getRange(routeRowNo, 4).setValue(block.asal);
      }
      if (!block.tujuanMentah || block.tujuanMentah.charAt(0) === "#") {
        targetSheet.getRange(routeRowNo, 5).setValue(block.tujuan);
      }
    }

    // Tulis hanya kolom input: B (Kode Brg) dan F:H (QTY, Keterangan 1, Keterangan 2).
    // Kolom C/D/E (Nama Brg & Stock As Is formula) tidak disentuh.
    var writtenRows = [];
    for (var w = 0; w < normalized.length; w++) {
      var rowNo = freeRows[w];
      var item = normalized[w];
      var kodeValue = /^\d+$/.test(item.kode) ? Number(item.kode) : item.kode;
      targetSheet.getRange(rowNo, 2).setValue(kodeValue);
      targetSheet.getRange(rowNo, 6, 1, 3).setValues([[item.qty, item.ket1, item.ket2]]);
      writtenRows.push(rowNo);
    }

    laporanInvalidateDataCaches_(["intra"]);

    return {
      success: true,
      message: "Berhasil menyimpan " + normalized.length + " barang ke " + cfgTarget.name +
        " (" + asal + " → " + tujuan + ").",
      saved: normalized.length,
      sheet: cfgTarget.name,
      sheetKey: cfgTarget.key,
      asal: asal,
      tujuan: tujuan,
      rows: writtenRows
    };
  } catch (err) {
    return {
      success: false,
      message: "Gagal menyimpan Intra Barang: " + (err && err.message ? err.message : err)
    };
  } finally {
    if (lock) {
      try { lock.releaseLock(); } catch (e) {}
    }
  }
}
