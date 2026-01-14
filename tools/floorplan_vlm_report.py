import argparse
import json
import os
import sys
import time
from pathlib import Path


def _write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False), encoding="utf-8")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Generate a text report for a floorplan image using the HuggingFace "
            "sabaridsnfuji/FloorPlanVisionAIAdaptor VLM (Unsloth + LoRA)."
        )
    )
    parser.add_argument("--image", required=True, help="Path to input floorplan image")
    parser.add_argument(
        "--out-dir",
        required=True,
        help="Directory to write vlm_report.{json,txt} (typically artifacts_runs/.../engine)",
    )
    parser.add_argument(
        "--model-id",
        default="sabaridsnfuji/FloorPlanVisionAIAdaptor",
        help="HuggingFace model repo id",
    )
    parser.add_argument(
        "--max-new-tokens",
        type=int,
        default=1024,
        help="Max tokens to generate",
    )
    parser.add_argument(
        "--temperature",
        type=float,
        default=0.7,
        help="Sampling temperature",
    )
    parser.add_argument(
        "--min-p",
        type=float,
        default=0.1,
        help="Minimum p (nucleus-like) sampling parameter used by some configs",
    )
    parser.add_argument(
        "--force-cpu",
        action="store_true",
        help=(
            "Attempt CPU inference (likely impractical for this 11B vision model). "
            "By default we skip if CUDA is unavailable."
        ),
    )

    args = parser.parse_args(argv)

    image_path = Path(args.image)
    out_dir = Path(args.out_dir)
    out_txt = out_dir / "vlm_report.txt"
    out_json = out_dir / "vlm_report.json"

    started = time.time()
    base_report = {
        "model_id": args.model_id,
        "image": str(image_path),
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "status": "unknown",
        "error": None,
        "device": None,
        "text": None,
        "elapsed_s": None,
        "notes": None,
    }

    if not image_path.exists():
        base_report["status"] = "error"
        base_report["error"] = f"image not found: {image_path}"
        _write_json(out_json, base_report)
        _write_text(out_txt, base_report["error"])
        return 0

    try:
        import torch

        has_cuda = bool(torch.cuda.is_available())
        if not has_cuda and not args.force_cpu:
            base_report["status"] = "skipped"
            base_report["notes"] = (
                "CUDA not available. This model is based on unsloth/llama-3.2-11b-vision "
                "and is generally not feasible on CPU. Re-run with --force-cpu to attempt anyway."
            )
            base_report["device"] = "cpu"
            base_report["elapsed_s"] = round(time.time() - started, 3)
            _write_json(out_json, base_report)
            _write_text(out_txt, base_report["notes"])
            return 0

        device = "cuda" if has_cuda and not args.force_cpu else "cpu"
        base_report["device"] = device

        # Unsloth is the recommended loader for this repo.
        try:
            from unsloth import FastVisionModel
        except Exception as e:
            base_report["status"] = "skipped"
            base_report["error"] = f"unsloth import failed: {e}"
            base_report["notes"] = (
                "On Windows, unsloth/bitsandbytes/triton often require WSL2/Linux + CUDA. "
                "If you want to try locally, consider running this under WSL2."
            )
            base_report["elapsed_s"] = round(time.time() - started, 3)
            _write_json(out_json, base_report)
            _write_text(out_txt, base_report["error"] + "\n" + (base_report["notes"] or ""))
            return 0

        from PIL import Image

        load_in_4bit = device == "cuda"

        model, tokenizer = FastVisionModel.from_pretrained(
            args.model_id,
            load_in_4bit=load_in_4bit,
            use_gradient_checkpointing="unsloth",
        )
        FastVisionModel.for_inference(model)

        img = Image.open(image_path)

        instruction = (
            "You are an expert in architecture and interior design. "
            "Analyze the floor plan image and describe accurately the key features, "
            "room count, layout, and any other important details you observe. "
            "Be concise and structured."
        )

        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "image"},
                    {"type": "text", "text": instruction},
                ],
            }
        ]

        input_text = tokenizer.apply_chat_template(messages, add_generation_prompt=True)

        inputs = tokenizer(
            img,
            input_text,
            add_special_tokens=False,
            return_tensors="pt",
        )

        if device == "cuda":
            inputs = inputs.to("cuda")
        else:
            inputs = inputs.to("cpu")

        # Capture output without streaming to stdout (so Electron can parse stdout reliably).
        with torch.inference_mode():
            out_tokens = model.generate(
                **inputs,
                max_new_tokens=int(args.max_new_tokens),
                use_cache=True,
                temperature=float(args.temperature),
                min_p=float(args.min_p),
            )

        decoded = tokenizer.decode(out_tokens[0], skip_special_tokens=True)

        # Heuristic: remove the prompt portion if present.
        # Some chat templates will echo the instruction; keep the tail if we can.
        text = decoded
        if instruction in text:
            text = text.split(instruction, 1)[-1].strip()
        text = text.strip()

        base_report["status"] = "ok"
        base_report["text"] = text
        base_report["elapsed_s"] = round(time.time() - started, 3)

        _write_json(out_json, base_report)
        _write_text(out_txt, text if text else "(empty output)")
        return 0

    except Exception as e:
        base_report["status"] = "error"
        base_report["error"] = str(e)
        base_report["elapsed_s"] = round(time.time() - started, 3)
        _write_json(out_json, base_report)
        _write_text(out_txt, f"error: {e}")
        return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
