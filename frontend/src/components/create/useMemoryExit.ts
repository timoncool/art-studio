import { api } from "../../lib/api";
import { art, type MemoryExit } from "../../lib/art";
import { useCreate } from "./createStore";
import { applyExit } from "./memoryExits";

const message = (problem: unknown) => (problem instanceof Error ? problem.message : String(problem));

/**
 * Applies a way out of a memory problem to the form and the settings and asks the plan again. With `retry`
 * the picture is sent again once the exit is applied: the way out of a picture that already failed.
 */
export function runMemoryExit(exit: MemoryExit, retry = false): Promise<void> {
  return applyExit(exit, {
    setSetting: (key, value) => api.setSelection(key, value),
    useSize: (size) => useCreate.setState({ exactSize: size }),
    setRaw: (key, value) => useCreate.setState((state) => ({ raw: { ...state.raw, [key]: value } })),
    installQuant: async (family, quant) => {
      await art.installQuant(family, quant);
      useCreate.setState({ notice: { key: "create.memory.quantStarted", values: { quant } } });
    },
    replan: () => {
      const state = useCreate.getState();
      // a smaller quantization is being downloaded: there is nothing to send yet
      const downloading = exit.kind === "smaller_quant" && !exit.quant.installed;
      if (retry && !downloading) void state.submit(exit.kind === "smaller_size" ? exit.size : undefined);
      else void state.askPlan();
    },
    failed: (problem) => useCreate.setState({ submitError: message(problem) }),
  });
}
