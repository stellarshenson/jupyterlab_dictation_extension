"""The bundle's sentencepiece tokenizer, without torch."""
import sentencepiece


class Tokenizer:
    def __init__(self, model_path):
        self._sp = sentencepiece.SentencePieceProcessor(str(model_path))

    def encode(self, text):
        return self._sp.encode(text, out_type=int)

    def decode(self, tokens):
        return self._sp.decode(tokens)
