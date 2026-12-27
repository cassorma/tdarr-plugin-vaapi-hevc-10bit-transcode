# VAAPI HEVC 10-bit Transcode (Force Non-10-bit)

A high-performance Tdarr plugin that leverages Intel VAAPI hardware acceleration to transcode video into the efficient 10-bit HEVC (H.265) format.

## 🛠 How It Works

This plugin is designed to "force" 10-bit encoding even on 8-bit sources, which can often reduce banding artifacts and improve overall compression efficiency.

### The Technical Pipeline:
The plugin utilizes a hybrid processing chain to balance speed and quality:
`Software Decode` $\rightarrow$ `CPU Filter` $\rightarrow$ `GPU Encode`

1. **Decoding:** The source file is decoded via software to ensure maximum precision.
2. **Filtering (CPU):** 
    - **Scaling:** If the source resolution is higher than 1080p (e.g., 4K), it is downscaled to 1080p to save massive amounts of space while maintaining high visual fidelity.
    - **Deinterlacing:** 1080i content is automatically converted to 1080p to remove "comb" artifacts.
    - **Tone-Mapping:** HDR content is tone-mapped to SDR, ensuring the colors look correct on standard displays.
3. **Encoding (GPU):** The processed frames are sent to the GPU via **VAAPI** and encoded into **HEVC Main 10 profile**.

## 🚀 Key Advantages
- **Hardware Speed:** By offloading the heaviest part of the process (encoding) to the GPU, CPU usage is kept low, allowing other server tasks to run smoothly.
- **10-Bit Depth:** Using a 10-bit profile reduces the "blockiness" seen in gradients (like skies or dark scenes) compared to standard 8-bit HEVC.
- **Universal Compatibility:** By standardizing to 1080p SDR, the resulting files are compatible with almost any modern media player.

## ⚙️ Hardware Requirements
- An Intel GPU supporting VAAPI (integrated graphics or Arc GPUs).
- Correct driver installation on the Tdarr Node.
