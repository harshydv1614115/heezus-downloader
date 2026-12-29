function requestJson(url, headers) {
  try {
    var response = http.get(url, headers || {});
    if (!response || response.error || response.statusCode < 200 || response.statusCode >= 300) {
      return {
        success: false,
        status: response ? response.statusCode : 0,
        data: null,
        error: response && response.error ? String(response.error) : "HTTP request failed"
      };
    }
    var body = typeof response.body === "string" ? JSON.parse(response.body) : response.body;
    return { success: true, status: response.statusCode, data: body, error: null };
  } catch (error) {
    return { success: false, status: 0, data: null, error: String(error) };
  }
}

function escapeLucene(term) {
  return String(term || "").replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, "\\$1");
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreCandidateMatch(doc, title, artist) {
  var docTitle = normalizeText(Array.isArray(doc.title) ? doc.title[0] : doc.title);
  var docCreator = normalizeText(Array.isArray(doc.creator) ? doc.creator.join(" ") : doc.creator);
  var targetTitle = normalizeText(title);
  var targetArtist = normalizeText(artist);

  if (!docTitle || !targetTitle) return 0;

  var score = 0;
  if (docTitle === targetTitle) score += 60;
  else if (docTitle.indexOf(targetTitle) !== -1) score += 35;

  if (targetArtist) {
    if (docCreator === targetArtist) score += 40;
    else if (docCreator.indexOf(targetArtist) !== -1 || docTitle.indexOf(targetArtist) !== -1) score += 25;
  }
  return score;
}

function encodeArchivePath(filename) {
  return String(filename || "")
    .split("/")
    .map(function (segment) { return encodeURIComponent(segment); })
    .join("/");
}

function pickAudioFile(files, quality) {
  if (!Array.isArray(files) || !files.length) return null;

  var wantLossless = quality === "lossless";
  var wantLossy = quality === "high";

  var losslessExts = [".flac", ".wav"];
  var lossyExts = [".mp3", ".m4a", ".ogg", ".opus"];
  var order = wantLossy
    ? lossyExts
    : wantLossless
      ? losslessExts
      : losslessExts.concat(lossyExts);

  for (var e = 0; e < order.length; e++) {
    var ext = order[e];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (!f || !f.name) continue;
      var lower = String(f.name).toLowerCase();
      if (lower.slice(-ext.length) !== ext) continue;
      if (f.source === "metadata") continue;
      return {
        name: String(f.name),
        ext: ext,
        codec: ext.slice(1).toUpperCase(),
        format: f.format ? String(f.format) : "",
        size: Number(f.size || 0)
      };
    }
  }
  return null;
}

function findArchiveIdentifier(title, artist) {
  var titleTokens = normalizeText(title).split(" ").filter(Boolean);
  var artistTokens = normalizeText(artist).split(" ").filter(Boolean);
  if (!titleTokens.length) return "";

  var clauses = titleTokens.map(function (t) { return "title:" + escapeLucene(t); });
  if (artistTokens.length) {
    clauses.push("(" + artistTokens.map(function (t) {
      return "(creator:" + escapeLucene(t) + " OR title:" + escapeLucene(t) + ")";
    }).join(" AND ") + ")");
  }

  var expr =
    "mediatype:audio AND " + clauses.join(" AND ") +
    " AND -collection:(podcasts OR podcasts_mirror OR podcasts_miscellaneous OR librivoxaudio OR audio_bookspoetry OR oldtimeradio)";

  var url =
    "https://archive.org/advancedsearch.php?q=" + encodeURIComponent(expr) +
    "&fl[]=identifier&fl[]=title&fl[]=creator&sort[]=downloads+desc&rows=5&output=json";

  var res = requestJson(url);
  if (!res.success || !res.data || !res.data.response || !Array.isArray(res.data.response.docs)) {
    return "";
  }

  var docs = res.data.response.docs;
  var bestId = "";
  var bestScore = 0;
  for (var i = 0; i < docs.length; i++) {
    var s = scoreCandidateMatch(docs[i], title, artist);
    if (s > bestScore && docs[i].identifier) {
      bestScore = s;
      bestId = String(docs[i].identifier);
    }
  }
  return bestScore >= 35 ? bestId : "";
}

function fetchMetadataAndFile(identifier, quality) {
  var metaUrl = "https://archive.org/metadata/" + encodeURIComponent(identifier);
  var res = requestJson(metaUrl);
  if (!res.success || !res.data || !Array.isArray(res.data.files)) {
    return null;
  }
  var picked = pickAudioFile(res.data.files, quality);
  if (!picked) return null;
  return {
    identifier: identifier,
    file: picked,
    downloadUrl: "https://archive.org/download/" + encodeURIComponent(identifier) + "/" + encodeArchivePath(picked.name)
  };
}

function initialize() {
  log.info("HEEZUS Archive Downloader initialized");
  return true;
}

function checkAvailability(isrc, title, artist, options) {
  try {
    var track = options && options.track ? options.track : {};
    var resolvedTitle = title || track.name || "";
    var resolvedArtist = artist || track.artists || "";
    var quality = (options && options.quality) || "best";

    // Only accept direct archive.org item IDs if explicitly from internet-archive,
    // otherwise require a verified title+artist match on archive.org.
    var candidateId = track.provider_id === "internet-archive" && track.id
      ? String(track.id)
      : findArchiveIdentifier(resolvedTitle, resolvedArtist);

    if (!candidateId) {
      return { available: false, reason: "No matching open-access audio item on Internet Archive" };
    }

    var resolved = fetchMetadataAndFile(candidateId, quality);
    if (!resolved) {
      return { available: false, reason: "No downloadable audio file found in Internet Archive item" };
    }

    return {
      available: true,
      track_id: candidateId,
      prepared_context: {
        identifier: candidateId,
        file_name: resolved.file.name,
        ext: resolved.file.ext,
        codec: resolved.file.codec,
        download_url: resolved.downloadUrl
      }
    };
  } catch (error) {
    return { available: false, reason: String(error) };
  }
}

function download(id, quality, path, options) {
  try {
    var resolved = fetchMetadataAndFile(String(id || ""), quality || "best");
    if (!resolved) {
      return { success: false, error_message: "Audio file not found on Internet Archive", error_type: "not_found" };
    }

    var dl = file.download(resolved.downloadUrl, path, { resume: true });
    if (!dl || !dl.success) {
      return {
        success: false,
        error_message: (dl && dl.error) ? String(dl.error) : "Download failed",
        error_type: (dl && dl.error_type) ? String(dl.error_type) : "network_error"
      };
    }

    return {
      success: true,
      file_path: dl.path || path,
      actual_extension: resolved.file.ext,
      audio_codec: resolved.file.codec
    };
  } catch (error) {
    return { success: false, error_message: String(error), error_type: "runtime_error" };
  }
}

function cleanup() {
  log.info("HEEZUS Archive Downloader stopped");
}

registerExtension({
  initialize: initialize,
  checkAvailability: checkAvailability,
  download: download,
  cleanup: cleanup
});
