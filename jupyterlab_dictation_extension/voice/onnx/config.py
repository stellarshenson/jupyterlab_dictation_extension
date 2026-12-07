"""VelvetVoice small model facts.

Taken from the bundle config and pocket_tts TTSModel: flow capacity 512,
latent dimension 32, transformer width 512, mimi 24 kHz at 12.5 frames per
second, encoder frame rate 200 Hz, drifting flow with temperature 0.3, EOS
threshold -1.0 and six frames before EOS is honoured. Text flags match the
bundle's config section.
"""

FLOW_CAPACITY = 512
FLOW_LDIM = 32
FLOW_DIM = 512
TEMP = 0.3
EOS_THRESHOLD = -1.0
MIN_FRAMES_BEFORE_EOS = 6

MIMI_SAMPLE_RATE = 24000
SAMPLE_RATE = 48000
FRAME_RATE = 12.5
ENCODER_FRAME_RATE = 200.0
RATIO = 16
DECODER_FRAMES = 16
# The decoder transformer caches 2048 positions with a 50-position context, so its
# linear cache fills after 128 latent frames. Replaying this many frames rebuilds
# the state from a window longer than the attention context and the decoder's
# convolution history without reaching the cache end; must be a multiple of
# DECODER_FRAMES so the replayed blocks stay aligned.
DECODER_REPLAY_FRAMES = 32
SAMPLES_PER_LATENT_24K = 1920
SAMPLES_PER_LATENT_48K = 3840

TOKENS_PER_SECOND_ESTIMATE = 3.0
GEN_SECONDS_PADDING = 2.0
MAX_TOKENS_PER_CHUNK = 50

PAD_WITH_SPACES_FOR_SHORT_INPUTS = False
REMOVE_SEMICOLONS = False
APPEND_TERMINAL_PUNCTUATION = True
CAPITALIZE_FIRST_LETTER = True
REPLACE_CHARACTERS = {
    "–": ",",
    "—": ",",
    "’": "'",
    "‘": "'",
}
