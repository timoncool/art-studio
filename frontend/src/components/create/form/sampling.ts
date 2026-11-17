/** What a model predicts at a step; a sampler or a schedule suits some of these. */
export type Prediction = "eps" | "v" | "flow";
export type Named = { name: string; fits: readonly Prediction[] };

const NOISE: readonly Prediction[] = ["eps", "v"];
const ANY: readonly Prediction[] = ["eps", "v", "flow"];

/** The samplers by the names the engine takes (`sample_method_to_str` of stable-diffusion.cpp). */
export const SAMPLERS: Named[] = [
  { name: "euler", fits: ANY },
  { name: "euler_a", fits: NOISE },
  { name: "heun", fits: ANY },
  { name: "dpm2", fits: ANY },
  { name: "dpm++2s_a", fits: NOISE },
  { name: "dpm++2m", fits: ANY },
  { name: "dpm++2mv2", fits: ANY },
  { name: "ipndm", fits: ANY },
  { name: "ipndm_v", fits: ANY },
  { name: "lcm", fits: ANY },
  { name: "ddim_trailing", fits: NOISE },
  { name: "tcd", fits: NOISE },
  { name: "res_multistep", fits: ANY },
  { name: "res_2s", fits: ANY },
  { name: "er_sde", fits: NOISE },
  { name: "euler_cfg_pp", fits: NOISE },
  { name: "euler_a_cfg_pp", fits: NOISE },
  { name: "euler_ge", fits: NOISE },
  { name: "dpm++2m_sde", fits: NOISE },
  { name: "dpm++2m_sde_bt", fits: NOISE },
  { name: "lms", fits: NOISE },
];

/** The schedules by the names the engine takes (`scheduler_to_str`); one made for a single model family fits none by type. */
export const SCHEDULERS: Named[] = [
  { name: "discrete", fits: ANY },
  { name: "karras", fits: NOISE },
  { name: "exponential", fits: NOISE },
  { name: "ays", fits: NOISE },
  { name: "gits", fits: NOISE },
  { name: "sgm_uniform", fits: ANY },
  { name: "simple", fits: ANY },
  { name: "smoothstep", fits: ANY },
  { name: "kl_optimal", fits: NOISE },
  { name: "lcm", fits: NOISE },
  { name: "bong_tangent", fits: ANY },
  { name: "ltx2", fits: [] },
  { name: "logit_normal", fits: ["flow"] },
  { name: "flux2", fits: ["flow"] },
  { name: "flux", fits: ["flow"] },
  { name: "beta", fits: ANY },
  { name: "llada_image", fits: [] },
];

/**
 * The names that suit the model's prediction type, in the engine's order. A model that does not say its type gets
 * the whole list; the names in `keep` (the model's own and the chosen one) stay whatever the type.
 */
export function fitting(list: Named[], prediction: Prediction | undefined, keep: (string | null | undefined)[] = []): string[] {
  return list.filter((one) => keep.includes(one.name) || prediction === undefined || one.fits.includes(prediction)).map((one) => one.name);
}
