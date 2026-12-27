# VAAPI HEVC 10-bit Transcode

Efficiently transcode video to 10-bit HEVC using VAAPI hardware acceleration.

### Key Features:
- **Hardware Accelerated:** Uses VAAPI for GPU encoding to reduce CPU load.
- **Optimized Pipeline:** Software decode $\rightarrow$ CPU filter $\rightarrow$ GPU encode.
- **Automatic Scaling:** Downscales content over 1080p to 1080p.
- **Quality Improvements:** Deinterlaces 1080i and tone-maps HDR to SDR for wider compatibility.