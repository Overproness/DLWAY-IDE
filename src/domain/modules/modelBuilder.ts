// Visual Model Builder domain types.
//
// Shapes are tracked WITHOUT the batch dimension (e.g. `[20]` for a flat
// 20-feature tabular input, `[3, 32, 32]` for a `[C, H, W]` image, `[50]`
// for a token sequence before embedding) — every layer here is
// batch-agnostic, so carrying a batch placeholder through every transform
// would only add noise. The UI prepends "B" cosmetically when displaying
// a shape to the user.
//
// v1 scope (documented, not silent): the canvas supports linear chains
// only (Input -> layer -> layer -> ... -> Output) — no branching/merge
// nodes (Concat/Add). This covers the vast majority of small models
// (MLP, CNN, RNN classifier) the plan's own templates target, and keeps
// the code generator a straight linear walk instead of a general DAG
// codegen problem.

export type LayerType =
    | 'linear'
    | 'conv2d'
    | 'maxpool2d'
    | 'avgpool2d'
    | 'flatten'
    | 'relu'
    | 'gelu'
    | 'sigmoid'
    | 'tanh'
    | 'dropout'
    | 'batchnorm1d'
    | 'batchnorm2d'
    | 'embedding'
    | 'lstm'
    | 'gru'
    | 'softmax';

export type LayerParamValue = number | boolean | string;

export interface LayerNode {
    id: string;
    type: LayerType;
    params: Record<string, LayerParamValue>;
}

export interface GraphEdge {
    from: string;
    to: string;
}

export interface ModelGraph {
    name: string;
    /** Shape without the batch dimension, e.g. `[20]` or `[3, 32, 32]`. */
    inputShape: number[];
    /** Target output shape without the batch dimension, e.g. `[10]` for 10 classes. */
    outputShape: number[];
    nodes: LayerNode[];
    edges: GraphEdge[];
}

export interface ShapeResult {
    nodeId: string;
    outShape: number[] | null;
    error?: string;
}

export interface ModelGraphSummary {
    name: string;
    layerCount: number;
    updatedAt: string;
}

export interface IModelBuilderRepository {
    graphGet(root: string, name: string): Promise<ModelGraph | null>;
    graphSave(root: string, name: string, graph: ModelGraph): Promise<void>;
    writeCode(root: string, name: string, code: string): Promise<{ path: string }>;
    list(root: string): Promise<ModelGraphSummary[]>;
}
