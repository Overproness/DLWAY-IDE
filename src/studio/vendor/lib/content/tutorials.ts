// The tutorials. Each one is served at /tutorials/<slug>; `content` is the small Markdown subset
// that components/marketing/content/Prose.tsx renders.

import { MODULE_TUTORIALS } from "./tutorialPages";

export interface Tutorial {
  slug: string;
  title: string;
  category: string;
  difficulty: "Beginner" | "Intermediate" | "Advanced";
  time: string;
  description: string;
  content: string;
}

const BASE_TUTORIALS: Tutorial[] = [
  {
    slug: "train-a-classifier-in-your-browser",
    title: "Train a Classifier in Your Browser, Start to Finish",
    category: "Getting Started",
    difficulty: "Beginner",
    time: "25 min",
    description: "Go from a CSV file to a trained, tested model without installing anything: load data, prepare it, design a network visually and train it on your own GPU.",
    content: `## What you will build
A model that classifies the rows of a table, trained on your own machine with nothing installed. Any small labelled table works; the classic Iris flowers dataset is a good first choice.

## Before you start
- A current version of Chrome or Edge
- A CSV file with one column that holds the label you want to predict

## Step 1: Create a project
Open the Studio and choose **New Project**. A project keeps your data, preparation steps, model and results together, either in the browser or in a folder on your disk.

## Step 2: Load the data
Open the **Data Hub** and add your CSV. It is parsed in the background and shown as a table, with a profile of every column: its type, how many values are missing, and how they are distributed. Nothing is uploaded.

## Step 3: Prepare it
With the dataset open, choose **PrepFlow** from the Data Hub's tools in the sidebar. Build a short flow: drop duplicate rows, fill in missing values, scale the numeric columns, then split the rows into a training set and a test set. Preview the data as it moves through the flow to check each step did what you meant.

## Step 4: Design the model
Open the **Model Builder**. Drag an input, two Dense layers and an output onto the canvas and connect them. Shapes are inferred as you connect, so a mismatch shows up on the canvas straight away, along with the parameter count.

## Step 5: Train
Press **Train**. Training runs on your GPU through WebGPU, or WebGL where WebGPU is unavailable. Loss and accuracy update as each epoch finishes.

## Step 6: Try it, then export
Open **Deployment**, type feature values into the playground and run inference. When the predictions look right, export the model.

## Where to go next
- Generate the code for your model and keep editing it by hand: [Visual Model Builder](/docs/model-builder)
- Make the whole sequence repeatable: [Pipelines](/docs/pipelines)
- Chart the results: [Dashboard](/docs/dashboard)`,
  },
  {
    slug: "first-neural-network",
    title: "Build Your First Neural Network",
    category: "Getting Started",
    difficulty: "Beginner",
    time: "30 min",
    description: "Learn to build, train, and evaluate a simple feedforward neural network from scratch using PyTorch in DLWAY.",
    content: `In this tutorial, you'll build a neural network that classifies handwritten digits from the MNIST dataset.

## Prerequisites
- Basic Python knowledge
- A DLWAY account
- A Jupyter or Kaggle kernel attached under **Settings → Compute**. PyTorch runs there; the in-browser Python runtime covers NumPy, pandas and scikit-learn

## Step 1: Open DLWAY
Open the Studio, create a project, and open the Explorer. Create a Python file for the model.

## Step 2: Define the Model

\`\`\`python
import torch
import torch.nn as nn

class NeuralNet(nn.Module):
    def __init__(self):
        super(NeuralNet, self).__init__()
        self.flatten = nn.Flatten()
        self.layers = nn.Sequential(
            nn.Linear(784, 512),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(512, 256),
            nn.ReLU(),
            nn.Dropout(0.2),
            nn.Linear(256, 10)
        )

    def forward(self, x):
        x = self.flatten(x)
        return self.layers(x)

model = NeuralNet()
print(model)
\`\`\`

## Step 3: Train the Model

\`\`\`python
criterion = nn.CrossEntropyLoss()
optimizer = torch.optim.Adam(model.parameters(), lr=0.001)

for epoch in range(10):
    for images, labels in train_loader:
        outputs = model(images)
        loss = criterion(outputs, labels)
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
    print(f'Epoch {epoch+1}/10, Loss: {loss.item():.4f}')
\`\`\`

## Step 4: Evaluate
Run the model on the test set and see your accuracy, typically 98%+ after 10 epochs.

## Next Steps
- Try changing the hidden layer sizes
- Add batch normalization
- Experiment with different optimizers`,
  },
  {
    slug: "pytorch-intro",
    title: "Intro to PyTorch in DLWAY",
    category: "Getting Started",
    difficulty: "Beginner",
    time: "20 min",
    description: "Get familiar with tensors, autograd and layers in PyTorch, running on a kernel attached to DLWAY.",
    content: `PyTorch runs on a Jupyter or Kaggle kernel that you attach to DLWAY under **Settings → Compute**; the in-browser Python runtime is for NumPy, pandas and scikit-learn work. With a kernel attached, this tutorial walks you through the basics.

## Tensors

\`\`\`python
import torch

# Create tensors
x = torch.tensor([1.0, 2.0, 3.0])
y = torch.zeros(3, 4)
z = torch.randn(2, 3)

print(x, y.shape, z)
\`\`\`

## Autograd

\`\`\`python
x = torch.tensor(2.0, requires_grad=True)
y = x ** 2 + 3 * x + 1
y.backward()
print(x.grad)  # dy/dx = 2x + 3 = 7
\`\`\`

## Building Layers

\`\`\`python
import torch.nn as nn

layer = nn.Linear(10, 5)
inp = torch.randn(32, 10)
out = layer(inp)
print(out.shape)  # [32, 5]
\`\`\``,
  },
  {
    slug: "data-loading",
    title: "Data Loading & Preprocessing",
    category: "Getting Started",
    difficulty: "Beginner",
    time: "25 min",
    description: "Learn to load, transform, and batch datasets using PyTorch DataLoader and torchvision transforms.",
    content: `### Using DataLoader

\`\`\`python
from torch.utils.data import DataLoader, TensorDataset
import torch

X = torch.randn(1000, 10)
y = torch.randint(0, 3, (1000,))

dataset = TensorDataset(X, y)
loader = DataLoader(dataset, batch_size=32, shuffle=True)

for batch_X, batch_y in loader:
    print(batch_X.shape, batch_y.shape)
    break
\`\`\`

## Transforms

\`\`\`python
from torchvision import transforms

transform = transforms.Compose([
    transforms.ToTensor(),
    transforms.Normalize(mean=[0.5], std=[0.5]),
    transforms.RandomHorizontalFlip(),
])
\`\`\``,
  },
  {
    slug: "resnet-classification",
    title: "Image Classification with ResNet",
    category: "Computer Vision",
    difficulty: "Intermediate",
    time: "45 min",
    description: "Fine-tune a pretrained ResNet-50 model on a custom image classification dataset using transfer learning.",
    content: `### Load Pretrained ResNet

\`\`\`python
import torchvision.models as models
import torch.nn as nn

model = models.resnet50(pretrained=True)

# Freeze all layers
for param in model.parameters():
    param.requires_grad = False

# Replace classifier
model.fc = nn.Linear(model.fc.in_features, num_classes)
\`\`\`

## Fine-tune

Only train the final layer for fast convergence on small datasets.`,
  },
  {
    slug: "yolo-detection",
    title: "Object Detection with YOLO",
    category: "Computer Vision",
    difficulty: "Advanced",
    time: "60 min",
    description: "Implement real-time object detection using YOLOv8 and visualize bounding boxes on images and video.",
    content: `### Install YOLOv8

\`\`\`python
# Install the ultralytics package on your kernel first
from ultralytics import YOLO

model = YOLO('yolov8n.pt')
results = model('image.jpg')
results[0].show()
\`\`\``,
  },
  {
    slug: "style-transfer",
    title: "Neural Style Transfer",
    category: "Computer Vision",
    difficulty: "Intermediate",
    time: "40 min",
    description: "Apply artistic styles from famous paintings to your photos using convolutional neural networks.",
    content: `### Extract Features

\`\`\`python
import torch
import torchvision.models as models

vgg = models.vgg19(pretrained=True).features.eval()

def get_features(image, model, layers=None):
    if layers is None:
        layers = {'0': 'conv1_1', '5': 'conv2_1',
                  '10': 'conv3_1', '19': 'conv4_1', '28': 'conv5_1'}
    features = {}
    x = image
    for name, layer in model._modules.items():
        x = layer(x)
        if name in layers:
            features[layers[name]] = x
    return features
\`\`\``,
  },
  {
    slug: "bert-classification",
    title: "Text Classification with BERT",
    category: "NLP",
    difficulty: "Intermediate",
    time: "50 min",
    description: "Fine-tune BERT for sentiment analysis or topic classification using the Hugging Face Transformers library.",
    content: `### Load BERT

\`\`\`python
from transformers import BertTokenizer, BertForSequenceClassification

tokenizer = BertTokenizer.from_pretrained('bert-base-uncased')
model = BertForSequenceClassification.from_pretrained('bert-base-uncased', num_labels=2)

text = "DLWAY is amazing!"
inputs = tokenizer(text, return_tensors='pt', truncation=True, max_length=128)
outputs = model(**inputs)
logits = outputs.logits
\`\`\``,
  },
  {
    slug: "gpt2-finetuning",
    title: "Fine-tuning GPT-2",
    category: "NLP",
    difficulty: "Advanced",
    time: "90 min",
    description: "Fine-tune GPT-2 on a custom text dataset to generate domain-specific text completions.",
    content: `### Load and Tokenize

\`\`\`python
from transformers import GPT2LMHeadModel, GPT2Tokenizer, TextDataset, DataCollatorForLanguageModeling

tokenizer = GPT2Tokenizer.from_pretrained('gpt2')
model = GPT2LMHeadModel.from_pretrained('gpt2')
\`\`\``,
  },
  {
    slug: "sentiment-analysis",
    title: "Sentiment Analysis Pipeline",
    category: "NLP",
    difficulty: "Beginner",
    time: "20 min",
    description: "Build a sentiment classifier using pre-trained models and evaluate it on real-world review datasets.",
    content: `### Quick Sentiment with Pipeline

\`\`\`python
from transformers import pipeline

classifier = pipeline("sentiment-analysis")
result = classifier("I absolutely love this product!")
print(result)  # [{'label': 'POSITIVE', 'score': 0.9998}]
\`\`\``,
  },
];

/** The module tutorials follow the first walk-through, ahead of the shorter code samples. */
export const TUTORIALS: Tutorial[] = [...BASE_TUTORIALS.slice(0, 1), ...MODULE_TUTORIALS, ...BASE_TUTORIALS.slice(1)];

/** Badge colours per difficulty. Kept here, not in a client component, so server-rendered pages can read it too. */
export const DIFFICULTY_STYLES: Record<Tutorial["difficulty"], string> = {
  Beginner: "bg-green-500/15 text-tone-success border-green-500/20",
  Intermediate: "bg-yellow-500/15 text-tone-warning border-yellow-500/20",
  Advanced: "bg-red-500/15 text-tone-danger border-red-500/20",
};

/** Only categories that have a tutorial, in the order they first appear. */
export const TUTORIAL_CATEGORIES: string[] = [...new Set(TUTORIALS.map((tutorial) => tutorial.category))];

export function findTutorial(slug: string): Tutorial | null {
  return TUTORIALS.find((tutorial) => tutorial.slug === slug) ?? null;
}

/** "25 min" as an ISO 8601 duration, for structured data. */
export function tutorialDuration(tutorial: Tutorial): string | undefined {
  const minutes = /^(\d+)\s*min/.exec(tutorial.time)?.[1];
  return minutes ? `PT${minutes}M` : undefined;
}
