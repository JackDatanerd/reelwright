# Models shipped with the media worker

## lr-asd.onnx: who is speaking
LR-ASD by Liao Junhua (MIT licence, copy in `lr-asd.LICENSE`), https://github.com/Junhua-Liao/LR-ASD.
Converted from its `weight/finetuning_TalkSet.model` to ONNX. The only change is that the two audio pooling layers are
written in their 2-D form (identical output), because ONNX does not take 3-D pooling on a 4-D tensor. The converted file
matched the original to within 3e-6 on random input.

The weights were trained by the author on public research datasets (AVA-ActiveSpeaker, TalkSet, built from VoxCeleb and
LRS3). The MIT licence is what the author grants; whether those datasets' own terms reach the weights is a question for a
lawyer if it matters to you.
