// The module worker's entry: it builds chunk arrays for the page and sends them back as transferables.
import { installWorker } from "./chunk-builder";

installWorker(globalThis as never);
