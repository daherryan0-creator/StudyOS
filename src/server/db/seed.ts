/**
 * First-run seed: the seven courses, with *starter* outlines for the Cambridge
 * subjects. Outlines are short topic headings paraphrased by hand to help with
 * progress tracking. They are not copies of Cambridge syllabus documents, and
 * every chapter and topic can be edited, reordered or deleted in the app.
 *
 * SABIS courses start empty on purpose: paste the table of contents from your
 * own SABIS book with "Import outline" on the course page.
 */
import { count, eq } from "drizzle-orm";
import { parseOutline, type CourseColor, type Curriculum, type PaperLevel } from "../../shared/domain";
import type { DB } from "./client";
import { activity, chapters, courses, papers, topics } from "./schema";

interface SeedCourse {
  curriculum: Curriculum;
  name: string;
  code: string;
  level: string;
  color: CourseColor;
  description: string;
  outline?: string;
}

const MATH_9709 = `
P1 · Quadratics
  - Completing the square and vertex form
  - Discriminant and nature of roots
  - Quadratic equations and inequalities
  - Simultaneous linear and quadratic equations
  - Equations reducible to quadratics
P1 · Functions
  - Domain, range and one-one functions
  - Composite functions
  - Inverse functions and their graphs
  - Graph transformations
P1 · Coordinate geometry
  - Gradient, midpoint and distance
  - Parallel and perpendicular lines
  - Equation of a circle
  - Intersections of lines and curves
P1 · Circular measure
  - Radians
  - Arc length and sector area
P1 · Trigonometry
  - Graphs of sin, cos and tan
  - Exact values and identities
  - Inverse trigonometric functions
  - Solving trigonometric equations
P1 · Series
  - Binomial expansion of (a + b)^n
  - Arithmetic progressions
  - Geometric progressions and sum to infinity
P1 · Differentiation
  - Gradient of a curve and the chain rule
  - Tangents and normals
  - Stationary points and their nature
  - Increasing/decreasing functions and rates of change
P1 · Integration
  - Integration as the reverse of differentiation
  - Definite integrals and areas
  - Volumes of revolution
  - Simple improper integrals
P3 · Algebra
  - Modulus equations and inequalities
  - Polynomial division, factor and remainder theorems
  - Partial fractions
  - Binomial expansion for rational n
P3 · Logarithmic and exponential functions
  - Laws of logarithms, ln x and e^x
  - Exponential equations and inequalities
  - Linearising relationships with logarithms
P3 · Trigonometry
  - sec, cosec, cot and their identities
  - Compound and double angle formulae
  - R cos(θ ± α) form
P3 · Differentiation
  - Product and quotient rules
  - Derivatives of exponential, log and trig functions
  - Implicit and parametric differentiation
P3 · Integration
  - Standard integrals
  - Using partial fractions and trig identities
  - Integration by substitution
  - Integration by parts
  - Trapezium rule
P3 · Numerical solution of equations
  - Locating roots by change of sign
  - Iterative formulae and convergence
P3 · Vectors
  - Vector arithmetic, magnitude and unit vectors
  - Scalar product and angles
  - Vector equations of lines, intersections and skew lines
P3 · Differential equations
  - Forming differential equations
  - Separable first-order equations
P3 · Complex numbers
  - Arithmetic, conjugates and polynomial roots
  - Argand diagrams and loci
  - Modulus-argument and exponential forms
M1 · Forces and equilibrium
  - Resolving forces and resultants
  - Friction and limiting equilibrium
M1 · Kinematics in a straight line
  - Displacement, velocity and acceleration graphs
  - Constant acceleration equations
  - Variable acceleration using calculus
M1 · Momentum
  - Conservation of momentum and collisions
M1 · Newton's laws of motion
  - Connected particles and pulleys
  - Motion on inclined planes
M1 · Energy, work and power
  - Work, kinetic and potential energy
  - Work–energy principle
  - Power and driving force
S1 · Representation of data
  - Stem-and-leaf, box plots, histograms, cumulative frequency
  - Measures of location and spread
S1 · Permutations and combinations
  - Arrangements with and without restrictions
  - Selections
S1 · Probability
  - Mutually exclusive and independent events
  - Conditional probability and tree diagrams
S1 · Discrete random variables
  - Probability distributions, E(X) and Var(X)
  - Binomial and geometric distributions
S1 · The normal distribution
  - Standardising and using tables
  - Normal approximation to the binomial
S2 · The Poisson distribution
  - Poisson model and approximations
S2 · Linear combinations of random variables
  - Expectation and variance of aX + bY
S2 · Continuous random variables
  - Probability density functions, mean, variance, median
S2 · Sampling and estimation
  - Sampling distributions and the central limit theorem
  - Unbiased estimates and confidence intervals
S2 · Hypothesis tests
  - Tests using binomial and Poisson distributions
  - Tests on a population mean
  - Type I and Type II errors
`;

const PHYSICS_9702 = `
AS · Physical quantities and units
  - SI units and homogeneity
  - Errors and uncertainties
  - Scalars and vectors
AS · Kinematics
  - Equations of motion
  - Projectile motion
AS · Dynamics
  - Momentum and Newton's laws
  - Non-uniform motion and drag
  - Conservation of linear momentum
AS · Forces, density and pressure
  - Turning effects of forces
  - Equilibrium of forces
  - Density and pressure
AS · Work, energy and power
  - Energy conservation and efficiency
  - Gravitational potential and kinetic energy
AS · Deformation of solids
  - Stress and strain, Young modulus
  - Elastic and plastic behaviour
AS · Waves
  - Progressive waves
  - Transverse and longitudinal waves
  - Doppler effect for sound
  - Electromagnetic spectrum
  - Polarisation
AS · Superposition
  - Stationary waves
  - Diffraction
  - Interference and two-source patterns
  - The diffraction grating
AS · Electricity
  - Current and charge
  - Potential difference and power
  - Resistance and resistivity
AS · D.C. circuits
  - Practical circuits and internal resistance
  - Kirchhoff's laws
  - Potential dividers
AS · Particle physics
  - Atoms, nuclei and radiation
  - Fundamental particles and quarks
A2 · Motion in a circle
  - Angular quantities
  - Centripetal acceleration and force
A2 · Gravitational fields
  - Gravitational field strength
  - Newton's law of gravitation
  - Gravitational potential
  - Circular orbits
A2 · Temperature
  - Thermal equilibrium and temperature scales
  - Specific heat capacity and latent heat
A2 · Ideal gases
  - The mole and the ideal gas equation
  - Kinetic theory of gases
A2 · Thermodynamics
  - Internal energy
  - First law of thermodynamics
A2 · Oscillations
  - Simple harmonic motion
  - Energy in SHM
  - Damped and forced oscillations, resonance
A2 · Electric fields
  - Field lines and uniform fields
  - Coulomb's law
  - Electric potential
A2 · Capacitance
  - Capacitors in circuits
  - Energy stored in a capacitor
  - Discharging a capacitor
A2 · Magnetic fields
  - Force on a current-carrying conductor
  - Force on a moving charge
  - Fields due to currents
  - Electromagnetic induction
A2 · Alternating currents
  - Characteristics of a.c.
  - Rectification and smoothing
A2 · Quantum physics
  - Photon energy and momentum
  - Photoelectric effect
  - Wave-particle duality
  - Energy levels and line spectra
A2 · Nuclear physics
  - Mass defect and binding energy
  - Radioactive decay and half-life
A2 · Medical physics
  - Ultrasound
  - X-rays
  - PET scanning
A2 · Astronomy and cosmology
  - Standard candles
  - Stellar radii
  - Hubble's law and the Big Bang
`;

const CHEMISTRY_9701 = `
AS · Atomic structure
  - Particles in the atom and isotopes
  - Electronic configuration and orbitals
  - Ionisation energy
AS · Atoms, molecules and stoichiometry
  - Relative masses and the mole
  - Formulae and equations
  - Reacting masses and volumes
AS · Chemical bonding
  - Ionic, covalent and dative bonding
  - Shapes of molecules
  - Electronegativity and bond polarity
  - Intermolecular forces and hydrogen bonding
  - Metallic bonding
AS · States of matter
  - The gaseous state and pV = nRT
  - Bonding and structure in solids
AS · Chemical energetics
  - Enthalpy change
  - Hess's law
  - Bond energies
AS · Electrochemistry
  - Redox and oxidation numbers
AS · Equilibria
  - Dynamic equilibrium and Le Chatelier
  - Kc and Kp
  - Brønsted–Lowry acids and bases
AS · Reaction kinetics
  - Rate of reaction
  - Boltzmann distribution and temperature
  - Catalysis
AS · Periodicity
  - Physical properties across Period 3
  - Chemical properties of Period 3 elements and oxides
AS · Group 2
  - Properties and reactions of Group 2
AS · Group 17
  - Physical properties of the halogens
  - Reactions of halogens and halide ions
AS · Nitrogen and sulfur
  - Nitrogen, ammonia and ammonium
  - Atmospheric oxides of nitrogen and sulfur
AS · Introduction to organic chemistry
  - Formulae, nomenclature and functional groups
  - Structural and stereoisomerism
  - Reaction mechanisms and terminology
AS · Hydrocarbons
  - Alkanes
  - Alkenes and electrophilic addition
AS · Halogen compounds
  - Halogenoalkanes and nucleophilic substitution
AS · Hydroxy compounds
  - Alcohols
AS · Carbonyl compounds
  - Aldehydes and ketones
AS · Carboxylic acids and derivatives
  - Carboxylic acids
  - Esters
AS · Nitrogen compounds
  - Primary amines, nitriles and hydroxynitriles
AS · Polymerisation
  - Addition polymerisation
AS · Organic synthesis
  - Multi-step synthetic routes
AS · Analytical techniques
  - Infrared spectroscopy
  - Mass spectrometry
A2 · Chemical energetics
  - Lattice energy and Born–Haber cycles
  - Enthalpies of solution and hydration
  - Entropy
  - Gibbs free energy
A2 · Electrochemistry
  - Electrolysis and Faraday's laws
  - Standard electrode potentials
  - The Nernst equation
A2 · Equilibria
  - pH, Ka and buffers
  - Solubility product
  - Partition coefficients
A2 · Reaction kinetics
  - Rate equations and orders
  - Homogeneous and heterogeneous catalysis
A2 · Group 2
  - Thermal stability and solubility trends
A2 · Transition elements
  - Properties of transition elements
  - Ligands and complex formation
  - Colour of complexes
  - Stereoisomerism in complexes
  - Stability constants
A2 · Introduction to A Level organic chemistry
  - Optical isomerism and further nomenclature
A2 · Hydrocarbons
  - Arenes
A2 · Halogen compounds
  - Halogenoarenes
A2 · Hydroxy compounds
  - Alcohols and phenol
A2 · Carboxylic acids and derivatives
  - Acidity and acyl chlorides
A2 · Nitrogen compounds
  - Amines and phenylamine
  - Azo compounds
  - Amides and amino acids
A2 · Polymerisation
  - Condensation polymers
  - Degradable polymers
A2 · Organic synthesis
  - Planning synthetic routes
A2 · Analytical techniques
  - Chromatography
  - Carbon-13 NMR
  - Proton NMR
`;

const SABIS_HINT =
  "Paste the table of contents from your SABIS book with “Import outline” to build chapters.";

export const SEED_COURSES: SeedCourse[] = [
  { curriculum: "sabis", name: "Calculus II", code: "", level: "Grade 12", color: "violet", description: SABIS_HINT },
  { curriculum: "sabis", name: "Physics", code: "", level: "Grade 12", color: "sky", description: SABIS_HINT },
  { curriculum: "sabis", name: "Chemistry", code: "", level: "Grade 12", color: "moss", description: SABIS_HINT },
  { curriculum: "sabis", name: "Economics", code: "", level: "Grade 12", color: "amber", description: SABIS_HINT },
  { curriculum: "sabis", name: "English", code: "", level: "Grade 12", color: "rose", description: SABIS_HINT },
  {
    curriculum: "cambridge",
    name: "Mathematics",
    code: "9709",
    level: "AS & A Level",
    color: "indigo",
    description: "Starter outline: P1, P3, M1, S1 and S2. Delete the components you are not sitting.",
    outline: MATH_9709,
  },
  {
    curriculum: "cambridge",
    name: "Physics",
    code: "9702",
    level: "AS & A Level",
    color: "teal",
    description: "Starter outline of AS and A2 topics. Edit freely.",
    outline: PHYSICS_9702,
  },
  {
    curriculum: "cambridge",
    name: "Chemistry",
    code: "9701",
    level: "AS & A Level",
    color: "coral",
    description: "Starter outline of AS and A2 topics. Edit freely.",
    outline: CHEMISTRY_9701,
  },
];

/** Insert an outline under a course, appending after existing chapters. */
export function insertOutline(db: DB, courseId: number, text: string, startPosition = 0) {
  const parsed = parseOutline(text);
  let chapterCount = 0;
  let topicCount = 0;
  db.transaction((tx) => {
    parsed.forEach((ch, i) => {
      const [row] = tx
        .insert(chapters)
        .values({ courseId, title: ch.title, position: startPosition + i })
        .returning({ id: chapters.id })
        .all();
      chapterCount++;
      if (ch.topics.length) {
        tx.insert(topics)
          .values(ch.topics.map((t, j) => ({ chapterId: row!.id, title: t, position: j })))
          .run();
        topicCount += ch.topics.length;
      }
    });
  });
  return { chapters: chapterCount, topics: topicCount };
}

// ---------------------------------------------------------------------------
// Cambridge exam components (papers)
// ---------------------------------------------------------------------------

interface PaperDef {
  code: string;
  short: string;
  name: string;
  level: PaperLevel;
  /** Chapters whose title starts with this prefix are assessed by this paper. */
  chapterPrefix?: string;
  notes?: string;
  /** Skills chapter to add when the paper has no content chapters. */
  skillsChapter?: string;
}

const PE_NOTE = "Practical skills paper: no new syllabus content.";

export const CAMBRIDGE_PAPERS: Record<string, PaperDef[]> = {
  "9709": [
    { code: "Paper 1", short: "P1", name: "Pure Mathematics 1", level: "AS", chapterPrefix: "P1 ·" },
    { code: "Paper 3", short: "P3", name: "Pure Mathematics 3", level: "A2", chapterPrefix: "P3 ·",
      notes: "P1 content is assumed knowledge." },
    { code: "Paper 4", short: "M1", name: "Mechanics", level: "AS", chapterPrefix: "M1 ·" },
    { code: "Paper 5", short: "S1", name: "Probability & Statistics 1", level: "AS", chapterPrefix: "S1 ·" },
    { code: "Paper 6", short: "S2", name: "Probability & Statistics 2", level: "A2", chapterPrefix: "S2 ·",
      notes: "S1 content is assumed knowledge." },
  ],
  "9702": [
    { code: "Paper 1", short: "P1", name: "Multiple Choice", level: "AS", notes: "Assesses AS content." },
    { code: "Paper 2", short: "P2", name: "AS Level Structured Questions", level: "AS", chapterPrefix: "AS ·" },
    { code: "Paper 3", short: "P3", name: "Advanced Practical Skills", level: "AS", notes: PE_NOTE },
    { code: "Paper 4", short: "P4", name: "A Level Structured Questions", level: "A2", chapterPrefix: "A2 ·",
      notes: "AS content can be needed as assumed knowledge." },
    { code: "Paper 5", short: "P5", name: "Planning, Analysis and Evaluation", level: "A2", notes: PE_NOTE,
      skillsChapter: `Paper 5 · Planning, analysis and evaluation
  - Defining the problem and the variables
  - Methods, measurements and safety
  - Analysing data: linearising and gradients
  - Uncertainties and error bars
  - Evaluating conclusions` },
  ],
  "9701": [
    { code: "Paper 1", short: "P1", name: "Multiple Choice", level: "AS", notes: "Assesses AS content." },
    { code: "Paper 2", short: "P2", name: "AS Level Structured Questions", level: "AS", chapterPrefix: "AS ·" },
    { code: "Paper 3", short: "P3", name: "Advanced Practical Skills", level: "AS", notes: PE_NOTE },
    { code: "Paper 4", short: "P4", name: "A Level Structured Questions", level: "A2", chapterPrefix: "A2 ·",
      notes: "AS content can be needed as assumed knowledge." },
    { code: "Paper 5", short: "P5", name: "Planning, Analysis and Evaluation", level: "A2", notes: PE_NOTE,
      skillsChapter: `Paper 5 · Planning, analysis and evaluation
  - Planning an investigation and identifying variables
  - Hazards, risk assessment and apparatus
  - Processing data and calculations
  - Graphs, anomalies and uncertainty
  - Evaluating procedures and conclusions` },
  ],
};

/**
 * Idempotent: for each Cambridge course with a known code and no papers yet,
 * create its papers and link chapters by title prefix. Never deletes or
 * renames anything. Returns how many courses were updated.
 */
export function ensureCambridgePapers(db: DB): number {
  const cams = db.select().from(courses).where(eq(courses.curriculum, "cambridge")).all();
  let updated = 0;
  for (const c of cams) {
    const defs = CAMBRIDGE_PAPERS[c.code];
    if (!defs) continue;
    const existing = db.select({ id: papers.id }).from(papers).where(eq(papers.courseId, c.id)).all();
    if (existing.length) continue;
    db.transaction((tx) => {
      const courseChapters = tx.select().from(chapters).where(eq(chapters.courseId, c.id)).all();
      let maxPos = Math.max(-1, ...courseChapters.map((ch) => ch.position));
      defs.forEach((d, i) => {
        const [p] = tx
          .insert(papers)
          .values({ courseId: c.id, code: d.code, short: d.short, name: d.name, level: d.level, notes: d.notes ?? "", position: i })
          .returning({ id: papers.id })
          .all();
        if (d.chapterPrefix) {
          for (const ch of courseChapters) {
            if (ch.title.startsWith(d.chapterPrefix)) {
              tx.update(chapters).set({ paperId: p!.id }).where(eq(chapters.id, ch.id)).run();
            }
          }
        }
        if (d.skillsChapter) {
          const parsed = parseOutline(d.skillsChapter)[0]!;
          if (!courseChapters.some((ch) => ch.title === parsed.title)) {
            const [row] = tx
              .insert(chapters)
              .values({ courseId: c.id, paperId: p!.id, title: parsed.title, position: ++maxPos })
              .returning({ id: chapters.id })
              .all();
            tx.insert(topics)
              .values(parsed.topics.map((t, j) => ({ chapterId: row!.id, title: t, position: j })))
              .run();
          }
        }
      });
    });
    updated++;
  }
  return updated;
}

export function seedIfEmpty(db: DB): boolean {
  const [{ n } = { n: 0 }] = db.select({ n: count() }).from(courses).all();
  if (n > 0) return false;
  SEED_COURSES.forEach((c, i) => {
    const [row] = db
      .insert(courses)
      .values({
        curriculum: c.curriculum,
        name: c.name,
        code: c.code,
        level: c.level,
        color: c.color,
        description: c.description,
        position: i,
      })
      .returning({ id: courses.id })
      .all();
    if (c.outline) insertOutline(db, row!.id, c.outline);
    db.insert(activity).values({ kind: "course_created", courseId: row!.id }).run();
  });
  return true;
}
