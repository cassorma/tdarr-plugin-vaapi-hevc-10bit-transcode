const details = () => {
  return {
    id: 'Tdarr_Plugin_cassorma_VaapiHEVC10Bit',
    Stage: 'Pre-processing',
    Name: 'VAAPI HEVC 10-bit Transcode (Force Non-10-bit)',
    Type: 'Video',
    Operation: 'Transcode',
    Description: 'Transcodes video to 10-bit HEVC using VAAPI hardware encoding.\n' +
      'Software decode → CPU filter → GPU encode.\n' +
      'Downscales to 1080p if over 1080p.\n' +
      'Deinterlaces 1080i to 1080p.\n' +
      'Tone-maps HDR to SDR.\n' +
      'Skips files that are already 10-bit HEVC SDR progressive ≤1080p.\n' +
      'Falls back to software libx265 when source has inconsistent color metadata\n' +
      '(mid-stream SPS changes that cause VAAPI filter graph reconfiguration failure).\n' +
      'Audio and subtitle streams are always copied.',
    Version: '1.20',
    Tags: 'ffmpeg,hevc,vaapi,10bit,video only',
    Inputs: [
      { name: 'ffprobe_path', type: 'string', tooltip: 'Path to the ffprobe binary.\n' + 'Leave blank to use the default Tdarr Docker path.\n' + 'Example: /opt/tdarr/Tdarr_Node/assets/app/ffmpeg/linux_x64/ffprobe' },
      { name: 'vaapi_device', type: 'string', tooltip: 'VAAPI render device path.\n' + 'Leave blank to use the default /dev/dri/renderD128.\n' + 'Example: /dev/dri/renderD128' },
      { name: 'qp', type: 'string', tooltip: 'Constant Quality (lower = better quality, higher bitrate).\n' + 'Recommended: 22-28\n' + 'Example: 25\n' + 'Used as -qp for VAAPI, -crf for libx265 fallback.' }
    ]
  };
};

const plugin = (file, librarySettings, inputs, otherArguments) => {
  const lib = require('../methods/lib')();
  inputs = lib.loadDefaultValues(inputs, details);

  const response = {
    processFile: false,
    preset: '',
    container: `.${file.container}`,
    FFmpegMode: true,
    infoLog: ''
  };

  // Resolve paths
  const ffprobeBin = inputs.ffprobe_path || '/opt/tdarr/Tdarr_Node/assets/app/ffmpeg/linux_x64/ffprobe';
  const vaapiDevice = inputs.vaapi_device || '/dev/dri/renderD128';
  const qp = inputs.qp || '23';

  // ffprobe the file (array form — no shell, no injection risk)
  let ffprobeData;
  try {
    ffprobeData = JSON.parse(
      require('child_process').execFileSync(
        ffprobeBin,
        ['-v', 'quiet', '-print_format', 'json', '-show_streams', file._id],
        { encoding: 'utf-8', timeout: 30000 }
      )
    );
  } catch (err) {
    response.infoLog = `ffprobe failed: ${err.message}`;
    return response;
  }

  // Multi-video-stream guard
  const videoStreams = ffprobeData.streams.filter(s => s.codec_type === 'video');
  if (videoStreams.length > 1) {
    response.infoLog = `Multiple video streams (${videoStreams.length}). Skipping.`;
    return response;
  }

  const videoStream = videoStreams[0];
  if (!videoStream) {
    response.infoLog = 'No video stream found. Skipping.';
    return response;
  }

  const codec = videoStream.codec_name;
  const profile = videoStream.profile || '';
  const pixFmt = videoStream.pix_fmt || '';
  const width = videoStream.width || 0;
  const height = videoStream.height || 0;
  const colorSpace = videoStream.color_space || '';
  const colorPrimaries = videoStream.color_primaries || '';
  const colorTrc = videoStream.color_transfer || '';
  const fieldOrder = videoStream.field_order || 'progressive';

  const isHevc = codec === 'hevc';
  const is10Bit = pixFmt.includes('10le') || profile.toLowerCase().includes('main 10') || profile.toLowerCase().includes('main10');
  const isHDR = colorTrc === 'smpte2084' || colorTrc === 'arib-std-b67';
  const isInterlaced = fieldOrder !== 'progressive' && fieldOrder !== '';
  const needsDownscale = height > 1080;
  const needsEvenScale = width % 2 !== 0 || height % 2 !== 0;

  if (isHevc && is10Bit && !isHDR && !needsDownscale && !needsEvenScale && !isInterlaced) {
    response.infoLog = 'Already 10-bit HEVC SDR progressive ≤1080p. Skipping.';
    return response;
  }

  // ─── MID-STREAM SPS CHANGE DETECTION ───────────────────────────────────────
  // If color_primaries or color_transfer is "unknown" or empty in the initial
  // probe, the file likely has inconsistent VUI fields in its H.264 SPS that
  // change mid-stream. This causes the VAAPI filter graph to reconfigure and
  // crash (hwupload → auto_scale format negotiation failure).
  //
  // This CANNOT be fixed with setparams or any other filter — the reconfiguration
  // is triggered at the decoder→filter boundary by the decoder reporting changed
  // parameters, and all downstream filters must reinitialize regardless.
  //
  // Solution: Fall back to software libx265 encode which has no such vulnerability.
  const hasDefectiveColorMeta =
    (colorPrimaries === 'unknown' || colorPrimaries === '') ||
    (colorTrc === 'unknown' || colorTrc === '');

  // Output colorspace tags
  const outColorspace = isHDR ? 'bt709' : (colorSpace || 'bt709');
  const outPrimaries = isHDR ? 'bt709' : (colorPrimaries || 'bt709');
  const outTrc = isHDR ? 'bt709' : (colorTrc || 'bt709');

  // Build info log
  const reasons = [];
  if (isHevc && !is10Bit) reasons.push('8-bit HEVC → 10-bit');
  if (!isHevc) reasons.push(`${codec} → HEVC`);
  if (isHDR) reasons.push(`HDR (${colorTrc}) → SDR`);
  if (isInterlaced && height > 1000) reasons.push(`${height}i → 1080p (deinterlace)`);
  else if (isInterlaced) reasons.push(`SD interlaced → progressive`);
  else if (needsDownscale) reasons.push(`${height}p → 1080p`);
  if (needsEvenScale && !needsDownscale && !isInterlaced) reasons.push(`odd dims (${width}x${height}) → even`);
  if (hasDefectiveColorMeta) reasons.push('inconsistent color metadata → libx265 fallback');

  response.infoLog = `Transcoding: ${reasons.join(', ')}`;

  // Build filter chain (software decode → CPU filters)
  const filters = [];

  // Deinterlace (must come before scale)
  if (isInterlaced) {
    filters.push('bwdif');
  }

  // Scale
  if (needsDownscale || (isInterlaced && height > 1000)) {
    filters.push('scale=1920:1080');
  } else if (needsEvenScale) {
    filters.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }

  // HDR → SDR tonemap
  if (isHDR) {
    filters.push('zscale=t=linear:npl=100,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:p=bt709:r=tv');
  }

  let outputArgs;

  if (hasDefectiveColorMeta) {
    // ─── SOFTWARE FALLBACK (libx265) ─────────────────────────────────────────
    // No GPU filters, no hwupload, no filter graph reconfiguration risk.
    // The format=p010le filter is sufficient for libx265 (CPU encoder).
    filters.push('format=p010le');
    const vf = filters.join(',');

    outputArgs = `-vf '${vf}' -c:v libx265 -profile:v main10 -pix_fmt p010le -crf ${qp} ` +
      `-colorspace ${outColorspace} -color_primaries ${outPrimaries} -color_trc ${outTrc} ` +
      `-tag:v hvc1 ` +
      `-c:a copy -c:s copy`;

  } else {
    // ─── VAAPI GPU ENCODE ────────────────────────────────────────────────────
    // Convert to p010le and upload to GPU for the hevc_vaapi encoder.
    filters.push('format=p010le,hwupload');
    const vf = filters.join(',');

    outputArgs = `-vaapi_device ${vaapiDevice} -vf '${vf}' -c:v hevc_vaapi -profile:v main10 -qp ${qp} ` +
      `-colorspace ${outColorspace} -color_primaries ${outPrimaries} -color_trc ${outTrc} ` +
      `-c:a copy -c:s copy`;
  }

  response.preset = `<io> ${outputArgs}`;
  response.processFile = true;
  return response;
};

module.exports.details = details;
module.exports.plugin = plugin;