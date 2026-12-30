# X4: Foundations X4 STATION VISUALIZER
*************************************************************
 This is not an alpha, beta release. It is an attempt to gain Ai experience, x4 modding knowledge and generally take a stab at a longer purpose for the project. Lots of things are
 subpar and can be improved with time and patience. If anyone can take this prototype and benefit from it, feel free to go at it. Any and all help with suggestions or such are greatly appreciated. TYIA
*************************************************************
This repository includes an implementation of a Node.js, Three.js browser based project that will read the construction plan .xml and present the structures contained within. .dae components are located and displayed.

## Prerequisites

1. **Python 3**: Make sure Python 3.x is installed and in your environment path.
2. **Game assets**: The models and textures come from your own copy of X4: Foundations. Extraction and conversion are covered in the [Game Asset Setup Guide](docs/ASSET_SETUP.md).

## Usage

Once the required packages are installed and verified, from the project directory run "npm run build" followed by "npm run dev"

The codebase when running will load a browser path printed by Vite ("localhost:3001", or the next free port). See [Installation.md](Installation.md) for the full environment setup.