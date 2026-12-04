import { motion } from 'motion/react';

interface StepperProps {
  activeStep: 1 | 2 | 3;
  step1Label?: string;
  onStepClick?: (step: 1 | 2 | 3) => void;
}

export function Stepper({
  activeStep,
  step1Label = 'Upload video',
  onStepClick,
}: StepperProps) {
  const steps: Array<{ num: 1 | 2 | 3; label: string }> = [
    { num: 1, label: step1Label },
    { num: 2, label: 'Preview & review' },
    { num: 3, label: 'Build twin' },
  ];

  return (
    <nav className="stepper" aria-label="Creation progress">
      {steps.map((step, idx) => {
        const isActive = step.num === activeStep;
        const isDone = step.num < activeStep;
        const isClickable = Boolean(onStepClick && step.num < activeStep);

        return (
          <div key={step.num} style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <motion.button
              type="button"
              className={`stepper-item ${isActive ? 'active' : ''} ${
                isDone ? 'done' : ''
              } ${isClickable ? 'clickable' : ''}`}
              whileHover={isClickable ? { scale: 1.03 } : undefined}
              whileTap={isClickable ? { scale: 0.97 } : undefined}
              onClick={() => {
                if (isClickable && onStepClick) {
                  onStepClick(step.num);
                }
              }}
            >
              <motion.span
                className="stepper-circle"
                animate={{
                  scale: isActive ? 1.08 : 1,
                }}
                transition={{ type: 'spring', stiffness: 400, damping: 22 }}
              >
                {step.num}
              </motion.span>
              <span>{step.label}</span>
            </motion.button>
            {idx < steps.length - 1 && (
              <motion.span
                className="stepper-line"
                animate={{
                  backgroundColor: isDone ? '#ffffff' : '#303036',
                }}
                transition={{ duration: 0.35 }}
              />
            )}
          </div>
        );
      })}
    </nav>
  );
}
