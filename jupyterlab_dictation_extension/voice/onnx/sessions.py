"""onnxruntime sessions on the CPU provider, without torch."""
import onnxruntime as ort

THREADS = 4  # the count transcription uses


def open_session(path):
    options = ort.SessionOptions()
    options.intra_op_num_threads = THREADS
    return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
