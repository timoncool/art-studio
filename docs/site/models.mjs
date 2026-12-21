export const MODEL_BENCH = [
  {
    "id": "qwen-image-21-turbo",
    "name": "Qwen-Image 2.1 Turbo",
    "quant": "Q8_0",
    "steps": 8,
    "firstS": 12.3,
    "secondS": 4.6,
    "vramGiB": 20.8
  },
  {
    "id": "flux3-klein",
    "name": "FLUX.3 Image Klein",
    "quant": "Q8_0",
    "steps": 16,
    "firstS": 9.9,
    "secondS": 5.0,
    "vramGiB": 12.5
  },
  {
    "id": "krea2-turbo",
    "name": "Krea 2 Turbo",
    "quant": "Q8_0",
    "steps": 8,
    "firstS": 13.3,
    "secondS": 5.9,
    "vramGiB": 20.2
  },
  {
    "id": "ideogram4",
    "name": "Ideogram 4.0",
    "quant": "Q4_0",
    "steps": 20,
    "firstS": 28.0,
    "secondS": 22.4,
    "vramGiB": 20.4
  },
  {
    "id": "ideogram4-6",
    "name": "Ideogram 4.6 dev",
    "quant": "Q4_K_M",
    "steps": 12,
    "firstS": 13.2,
    "secondS": 7.6,
    "vramGiB": 13.4
  },
  {
    "id": "p-h3-image",
    "name": "P-H3-Image",
    "quant": "Q6_K",
    "steps": 8,
    "firstS": 15.3,
    "secondS": 4.0,
    "vramGiB": 20.7
  },
  {
    "id": "minimax-h3-image",
    "name": "MiniMax H3-Image",
    "quant": "Q6_K",
    "steps": 6,
    "firstS": 20.7,
    "secondS": 3.1,
    "vramGiB": 20.7
  },
  {
    "id": "fibo2-edit-turbo",
    "name": "Fibo 2.0 Edit Turbo",
    "quant": "Q4_K_M",
    "steps": 4,
    "firstS": 6.4,
    "secondS": 3.4,
    "vramGiB": 12.4
  },
  {
    "id": "krea2-raw",
    "name": "Krea 2 Raw",
    "quant": "Q8_0",
    "steps": 52,
    "firstS": 79.1,
    "secondS": 77.3,
    "vramGiB": 18.2
  }
];

export const BACKEND_BENCH = [
  {
    id: 'cuda13',
    name: 'CUDA 13',
    warmS: 6.1,
    coldS: 8.3,
    vramGB: 9.0,
  },
  {
    id: 'cuda12',
    name: 'CUDA 12',
    warmS: 7.2,
    coldS: 10.2,
    vramGB: 9.7,
  },
  {
    id: 'vulkan',
    name: 'Vulkan',
    warmS: 12.2,
    coldS: 22.3,
    vramGB: 9.2,
  },
  {
    id: 'cpu',
    name: 'CPU',
    warmS: null,
    coldS: 290.6,
    vramGB: null,
  },
];
