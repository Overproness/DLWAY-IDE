//! "New Project" (docs/native-port/15 item 7, docs/mvs/04-ide-core.md C-6): a folder made from a template, a Git
//! repository if asked, and trust (DLWAY made it, so its code may run).

use std::path::{Path, PathBuf};

const IRIS_CSV: &str = include_str!("../../../../src/public/samples/iris.csv");

const GITIGNORE: &str = "# Python\n__pycache__/\n*.pyc\n.venv/\nvenv/\n.ipynb_checkpoints/\n\n# DLWAY keeps its data copies and caches here (records travel in .dlway/project.db, also left out)\n.dlway/\n# State the IDE keeps while the folder is open\n.aim/\n.kortex/\n.cursor/debug.log\n\n# Runs and exports\nruns/\noutputs/\n";

fn notebook(cells: &[(&str, &str)]) -> String {
    let cells: Vec<serde_json::Value> = cells
        .iter()
        .enumerate()
        .map(|(i, (kind, source))| {
            let lines: Vec<String> = {
                let parts: Vec<&str> = source.split('\n').collect();
                parts.iter().enumerate().map(|(j, line)| if j + 1 < parts.len() { format!("{line}\n") } else { line.to_string() }).filter(|l| !l.is_empty()).collect()
            };
            let mut cell = serde_json::json!({ "cell_type": kind, "id": format!("cell-{i}"), "metadata": {}, "source": lines });
            if *kind == "code" {
                cell["execution_count"] = serde_json::Value::Null;
                cell["outputs"] = serde_json::json!([]);
            }
            cell
        })
        .collect();
    let doc = serde_json::json!({
        "cells": cells,
        "metadata": { "kernelspec": { "display_name": "Python 3", "language": "python", "name": "python3" }, "language_info": { "name": "python" } },
        "nbformat": 4,
        "nbformat_minor": 5
    });
    serde_json::to_string_pretty(&doc).unwrap_or_default() + "\n"
}

/// The files of a template, as (relative path, content).
pub fn template_files(template: &str, name: &str) -> Result<Vec<(String, String)>, String> {
    let readme = |about: &str| format!("# {name}\n\n{about}\n\nMade with DLWAY. Open the folder in DLWAY to work with its data, notebooks and models.\n");
    let mut files = vec![(".gitignore".to_string(), GITIGNORE.to_string())];
    match template {
        "empty" => files.push(("README.md".into(), readme("A new project."))),
        "python-data-science" => {
            files.push(("README.md".into(), readme("A Python data science project: data in `data/`, exploration in `notebooks/`, code in `src/`.")));
            files.push(("requirements.txt".into(), "numpy\npandas\nmatplotlib\nscikit-learn\n".into()));
            files.push(("data/.gitkeep".into(), String::new()));
            files.push(("src/main.py".into(), "\"\"\"Start here.\"\"\"\n\n\ndef main() -> None:\n    print(\"Hello from DLWAY\")\n\n\nif __name__ == \"__main__\":\n    main()\n".into()));
            files.push(("notebooks/explore.ipynb".into(), notebook(&[("markdown", "# Explore\nLoad a file from `data/` and look at it."), ("code", "import pandas as pd\n# df = pd.read_csv('../data/your-file.csv')\n# df.head()")])));
        }
        "iris" => {
            files.push(("README.md".into(), readme("The iris flowers: a first classification project. `data/iris.csv` holds the measurements; `notebooks/iris.ipynb` explores them and trains a model; `train.py` does the same as a script.")));
            files.push(("requirements.txt".into(), "numpy\npandas\nmatplotlib\nscikit-learn\n".into()));
            files.push(("data/iris.csv".into(), IRIS_CSV.to_string()));
            files.push((
                "notebooks/iris.ipynb".into(),
                notebook(&[
                    ("markdown", "# Iris\nMeasurements of 150 flowers of three species."),
                    ("code", "import pandas as pd\ndf = pd.read_csv('../data/iris.csv')\ndf.describe()"),
                    ("code", "import matplotlib.pyplot as plt\nfor species, part in df.groupby('species'):\n    plt.scatter(part['petal_length'], part['petal_width'], label=species)\nplt.xlabel('petal length'); plt.ylabel('petal width'); plt.legend()"),
                    ("code", "from sklearn.model_selection import train_test_split\nfrom sklearn.ensemble import RandomForestClassifier\nX, y = df.drop(columns='species'), df['species']\nX_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)\nmodel = RandomForestClassifier(random_state=42).fit(X_train, y_train)\nprint('accuracy', model.score(X_test, y_test))"),
                ]),
            ));
            files.push(("train.py".into(), "\"\"\"Trains a random forest on data/iris.csv and prints its accuracy.\"\"\"\nfrom pathlib import Path\n\nimport pandas as pd\nfrom sklearn.ensemble import RandomForestClassifier\nfrom sklearn.model_selection import train_test_split\n\ndf = pd.read_csv(Path(__file__).parent / \"data\" / \"iris.csv\")\nX, y = df.drop(columns=\"species\"), df[\"species\"]\nX_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)\nmodel = RandomForestClassifier(random_state=42).fit(X_train, y_train)\nprint(\"accuracy\", model.score(X_test, y_test))\n".into()));
        }
        "digits" => {
            files.push(("README.md".into(), readme("Handwritten digits: an image classification project with PyTorch. `train.py` trains a small convolutional network on scikit-learn's 8×8 digits (no download), on the GPU when there is one.")));
            files.push(("requirements.txt".into(), "numpy\nscikit-learn\nmatplotlib\ntorch\n".into()));
            files.push(("train.py".into(), DIGITS_TRAIN.into()));
            files.push((
                "notebooks/digits.ipynb".into(),
                notebook(&[
                    ("markdown", "# Digits\n1,797 handwritten digits, 8×8 pixels."),
                    ("code", "from sklearn.datasets import load_digits\nimport matplotlib.pyplot as plt\ndigits = load_digits()\nfig, axes = plt.subplots(1, 8, figsize=(8, 1.5))\nfor ax, image, label in zip(axes, digits.images, digits.target):\n    ax.imshow(image, cmap='gray_r'); ax.set_title(label); ax.axis('off')"),
                ]),
            ));
        }
        other => return Err(format!("There is no template called {other}.")),
    }
    Ok(files)
}

const DIGITS_TRAIN: &str = r#""""A small convolutional network on scikit-learn's digits, with PyTorch (GPU when available)."""
import torch
from torch import nn
from sklearn.datasets import load_digits
from sklearn.model_selection import train_test_split

device = "cuda" if torch.cuda.is_available() else "cpu"
digits = load_digits()
X = torch.tensor(digits.images, dtype=torch.float32).unsqueeze(1) / 16.0
y = torch.tensor(digits.target)
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=0, stratify=y)

model = nn.Sequential(
    nn.Conv2d(1, 16, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2),
    nn.Conv2d(16, 32, 3, padding=1), nn.ReLU(), nn.MaxPool2d(2),
    nn.Flatten(), nn.Linear(32 * 2 * 2, 64), nn.ReLU(), nn.Linear(64, 10),
).to(device)
optimizer = torch.optim.Adam(model.parameters(), lr=1e-3)
loss_fn = nn.CrossEntropyLoss()

for epoch in range(15):
    model.train()
    for start in range(0, len(X_train), 64):
        xb, yb = X_train[start:start + 64].to(device), y_train[start:start + 64].to(device)
        optimizer.zero_grad()
        loss = loss_fn(model(xb), yb)
        loss.backward()
        optimizer.step()
    model.eval()
    with torch.no_grad():
        accuracy = (model(X_test.to(device)).argmax(1).cpu() == y_test).float().mean().item()
    print(f"epoch {epoch + 1}: loss {loss.item():.3f}, test accuracy {accuracy:.3f} ({device})")
"#;

/// Makes the project folder `parent/name` from a template. Fails when the folder exists and is not empty.
pub fn create(parent: &Path, name: &str, template: &str, git: bool) -> Result<PathBuf, String> {
    let clean = name.trim();
    if clean.is_empty() || clean.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) || clean == "." || clean == ".." {
        return Err("Give the project a name that can be a folder name.".to_string());
    }
    if !parent.is_dir() {
        return Err(format!("{} is not a folder.", parent.display()));
    }
    let root = parent.join(clean);
    if root.exists() && std::fs::read_dir(&root).map(|mut d| d.next().is_some()).unwrap_or(true) {
        return Err(format!("{} already exists and is not empty.", root.display()));
    }
    let files = template_files(template, clean)?;
    std::fs::create_dir_all(&root).map_err(|e| format!("The folder could not be made: {e}"))?;
    for (relative, content) in files {
        let path = root.join(&relative);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, content).map_err(|e| format!("{relative} could not be written: {e}"))?;
    }
    if git {
        use crate::process_ext::CommandExtHidden;
        let _ = std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).hidden().output();
    }
    Ok(root)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_makes_its_files_and_a_notebook_that_reads() {
        for template in ["empty", "python-data-science", "iris", "digits"] {
            let parent = std::env::temp_dir().join(format!("dlway-newproj-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&parent).unwrap();
            let root = create(&parent, "My Project", template, false).unwrap();
            assert!(root.join(".gitignore").is_file(), "{template}");
            assert!(root.join("README.md").is_file(), "{template}");
            for entry in walk(&root) {
                if entry.extension().map(|e| e == "ipynb").unwrap_or(false) {
                    let nb: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&entry).unwrap()).unwrap();
                    assert!(nb["cells"].as_array().unwrap().len() >= 2);
                }
            }
            if template == "iris" {
                assert!(std::fs::read_to_string(root.join("data/iris.csv")).unwrap().starts_with("sepal_length"));
            }
            // A second project of the same name is refused.
            assert!(create(&parent, "My Project", template, false).is_err());
            let _ = std::fs::remove_dir_all(parent);
        }
        assert!(create(&std::env::temp_dir(), "bad/name", "empty", false).is_err());
        assert!(template_files("unknown", "x").is_err());
    }

    fn walk(dir: &Path) -> Vec<PathBuf> {
        let mut out = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                out.extend(walk(&path));
            } else {
                out.push(path);
            }
        }
        out
    }
}
