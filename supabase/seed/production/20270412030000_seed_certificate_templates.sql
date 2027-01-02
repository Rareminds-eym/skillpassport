-- Starting certificate designs and rules, the same as the designs that used to be in the app code:
--   teacher -> gold, school and college learners -> blue.
-- Only these two designs are seeded: admins add any other design as a custom template in sp-dash-2.
-- The dev and production files are identical. Run it once per environment, with the migration.
-- Running it again never changes existing designs or rules. The default rules are added only when the
-- rules table is empty, so a re-run adds them back only if every rule has been deleted.
BEGIN;

INSERT INTO public.certificate_templates (code, version, name, status, width, height, labels, html_template)
VALUES ('standard_blue', 1, 'Standard (Blue)', 'published', 3579, 2551,
$labels${
  "course": {
    "certificate_type": "of COMPLETION",
    "achievement_text": "has successfully completed the course on",
    "date_label": "completed on"
  },
  "webinar": {
    "certificate_type": "of PARTICIPATION",
    "achievement_text": "has actively participated in the webinar session on",
    "date_label": "conducted on"
  }
}$labels$::jsonb,
$tpl$<!doctype html>
<html>
  <head>
    <title>Certificate {{certificate_type}} - {{learner_name}}</title>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta http-equiv="X-UA-Compatible" content="IE=Edge">
    
    <!-- Google Fonts -->
    <link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Open+Sans:300,regular,500,600,700,800&subset=latin">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Montserrat:100,200,300,regular,500,600,700,800,900&subset=latin">
    <link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Poppins:100,200,300,regular,500,600,700,800,900&subset=latin">
    
    <style>
      /* Reset and base styles */
      * {
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }
      
      html, body {
        width: 3579px;
        height: 2551px;
        min-height: 2551px;
        overflow: visible;
        font-family: 'Open Sans', sans-serif;
      }
      
      .background {
        width: 3579px;
        height: 2551px;
        min-height: 2551px;
        overflow: hidden;
        position: relative;
      }
      
      /* Layout structure - Removed complex flex layout */
      
      /* Certificate Title - Absolutely Positioned */
      .title {
        position: absolute;
        top: 250px;
        left: 350px;
        text-align: center;
        z-index: 2;
      }
      
      .certificate {
        font-family: 'Montserrat', sans-serif;
        font-size: 9.5rem;
        font-weight: 700;
        color: #ffffff;
        text-transform: uppercase;
        letter-spacing: 15px;
        margin-bottom: 40px;
        line-height: 1;
        display: block;
        white-space: nowrap;
      }
      
      .text {
        font-family: 'Montserrat', sans-serif;
        font-size: 4.5rem;
        font-weight: 400;
        color: #ffffff;
        text-transform: uppercase;
        letter-spacing: 12px;
        line-height: 1;
        display: block;
        white-space: nowrap;
      }
      
      /* Skill Ecosystem Logo - Absolutely Positioned */
      .skill-ecosystem-logo {
        position: absolute;
        top: 1350px;
        left: 350px;
        width: 520px;
        height: 520px;
        z-index: 2;
      }
      
      /* Right column - Certificate content - Absolutely Positioned */
      .col-2 {
        position: absolute;
        top: 50%;
        left: 1400px;
        width: 2129px;
        transform: translateY(-50%);
        max-width: none;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        text-align: center;
        z-index: 2;
        padding: 0 50px;
      }
      
      /* "THIS IS TO CERTIFY THAT" */
      .text-2 {
        font-family: 'Open Sans', sans-serif;
        font-size: 3.5rem;
        font-weight: 500;
        color: #333333;
        text-transform: uppercase;
        letter-spacing: 8px;
        margin-bottom: 50px;
      }
      
      /* Student name */
      .student-name {
        font-family: 'Poppins', sans-serif;
        font-size: 5rem;
        font-weight: 700;
        color: #031e51;
        text-align: center;
        margin: 0 0 40px 0;
        line-height: 1.1;
      }
      
      /* Student ID line */
      .text-3 {
        font-family: 'Open Sans', sans-serif;
        font-size: 3rem;
        font-weight: 400;
        color: #333333;
        line-height: 1.6;
        margin: 0 0 60px 0;
        text-align: center;
      }
      
      .text-3 strong {
        font-size: 3.2rem;
        font-weight: 500;
        color: #031e51;
      }
      
      /* Course name */
      .course-name {
        font-family: 'Poppins', sans-serif;
        font-size: 3.2rem;
        font-weight: 700;
        color: #031e51;
        text-align: center;
        margin: 0 0 60px 0;
        line-height: 1.3;
        max-width: 90%;
      }
      
      /* Date line */
      .text-4 {
        font-family: 'Open Sans', sans-serif;
        font-size: 3rem;
        font-weight: 400;
        color: #333333;
        margin: 0;
        text-align: center;
      }
      
      .completion-date {
        font-weight: 700;
        color: #031e51;
      }
      
      /* Signature Section - Left */
      .signature-left {
        position: absolute;
        bottom: 420px;
        left: 1900px;
        transform: none;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        z-index: 2;
        background: rgba(255, 255, 255, 0.95);
        padding: 30px 40px;
        border-radius: 8px;
        min-width: 400px;
      }
      
      /* Signature Section - Right */
      .signature-right {
        position: absolute;
        bottom: 420px;
        left: 2500px;
        transform: none;
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        z-index: 2;
        background: rgba(255, 255, 255, 0.95);
        padding: 30px 40px;
        border-radius: 8px;
        min-width: 400px;
      }
      
      /* Signature Line */
      .signature-line {
        width: 320px;
        height: 2px;
        background-color: #333333;
        margin: 20px 0 15px 0;
      }
      
      /* Signature Name */
      .signature-name {
        font-family: 'Open Sans', sans-serif;
        font-size: 2rem;
        font-weight: 600;
        color: #000000;
        margin: 0 0 8px 0;
        line-height: 1.3;
      }
      
      /* Signature Title */
      .signature-title {
        font-family: 'Open Sans', sans-serif;
        font-size: 1.5rem;
        font-weight: 400;
        color: #666666;
        margin: 0;
        line-height: 1.3;
      }
      
      /* Platform Name */
      .platform-name {
        position: absolute;
        bottom: 250px;
        left: 1900px;
        width: 1100px;
        font-family: 'Open Sans', sans-serif;
        font-size: 2.8rem;
        font-weight: 800;
        color: #333333;
        text-align: center;
        transform: none;
        z-index: 2;
      }
      
      /* Rareminds logo */
      .rareminds-logo-01-copy-1 {
        position: absolute;
        top: 80px;
        right: 50px;
        width: 841px;
        height: 219px;
        z-index: 2;
      }
      
      /* Credential ID */
      .credential-id {
        position: absolute;
        bottom: 80px;
        right: 50px;
        font-family: 'Open Sans', sans-serif;
        font-size: 2.4rem;
        font-weight: 500;
        color: #333333;
        text-align: right;
        line-height: 1.5;
        z-index: 2;
      }
      
      /* Graphic elements */
      .graphic-copy {
        position: absolute;
        top: 0;
        left: 0;
        width: 3094px;
        height: 2551px;
        z-index: 1;
        max-width: none;
      }
      
      /* Ensure container shows all content */
      .background::before {
        content: '';
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: #ffffff;
        z-index: 0;
      }
    </style>
  </head>
  <body style="width: 3579px; height: 2551px; min-height: 2551px; margin: 0; padding: 0; overflow: visible;">
    <div class="background" style="width: 3579px; height: 2551px; min-height: 2551px; position: relative; overflow: hidden;">
      <img class="graphic-copy" src="{{base_url}}/assets/images/certificate/learner/graphic_copy.png" alt="Decorative certificate background pattern" width="3094" height="2551">
      
      <!-- Certificate Title - Absolutely Positioned -->
      <div class="title">
        <p class="certificate">Certificate</p>
        <p class="text">{{certificate_type}}</p>
      </div>
      
      <!-- Skill Ecosystem Logo - Absolutely Positioned -->
      <img class="skill-ecosystem-logo" src="{{base_url}}/assets/images/certificate/learner/skill_ecosystem_logo.png" alt="Skill Ecosystem Platform Logo" width="520" height="520">
      
      <!-- Right Side Content -->
      <div class="col-2">
        <p class="text-2">This is to certify that</p>
        <p class="student-name">{{learner_name_upper}}</p>
        <p class="text-3">with Learner Id <strong>{{learner_id}}</strong><br>{{achievement_text}}</p>
        <p class="course-name">{{course_name}}</p>
        <p class="text-4">{{date_label}} <span class="completion-date">{{completion_date}}</span></p>
      </div>
      
      <!-- Footer Signatures - Simplified Structure -->
      <div class="signature-left">
        <img src="{{base_url}}/assets/certificates/instructor.png" alt="Instructor Signature" width="150" height="60">
        <div class="signature-line"></div>
        <p class="signature-title">Course Instructor</p>
      </div>
      
      <div class="signature-right">
        <img src="{{base_url}}/assets/certificates/admin.png" alt="Administrator Signature" width="150" height="60">
        <div class="signature-line"></div>
        <p class="signature-title">Platform Administrator</p>
      </div>
      
      <!-- Platform Name -->
      <div class="platform-name">Rareminds Skill Ecosystem Platform</div>
      
      <img class="rareminds-logo-01-copy-1" src="{{base_url}}/assets/images/certificate/learner/rareminds_logo-01_copy_1.png" alt="Rareminds Company Logo">
      <div class="credential-id">Credential ID: {{credential_id}}</div>
    </div>
  </body>
</html>$tpl$)
ON CONFLICT (code, version) DO NOTHING;

INSERT INTO public.certificate_templates (code, version, name, status, width, height, labels, html_template)
VALUES ('educator_gold', 1, 'Educator (Gold)', 'published', 3579, 2551,
$labels${
  "course": {
    "certificate_type": "OF COMPLETION",
    "achievement_text": "successfully completed the course on",
    "date_label": "completed on"
  },
  "webinar": {
    "certificate_type": "OF PARTICIPATION",
    "achievement_text": "participated in",
    "date_label": "conducted by Rareminds on"
  }
}$labels$::jsonb,
$tpl$<!doctype html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Rareminds | Certificate {{certificate_type}}</title>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;500;600;700&family=Cormorant+Garamond:wght@600;700&display=swap">
    <style>
        :root {
            --gold: #f4c64d;
            --bright: #ffdb60;
            --ink: #050505
        }

        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
        }

        html, body {
            width: 3579px;
            height: 2551px;
            min-height: 2551px;
            overflow: visible;
            font-family: Montserrat, Arial, sans-serif;
            background: radial-gradient(ellipse at 50% 45%, #0b0b0b 0%, #030303 75%);
            color: white;
        }

        .background {
            position: relative;
            isolation: isolate;
            overflow: hidden;
            width: 3579px;
            height: 2551px;
            background: radial-gradient(ellipse at 50% 45%, #0b0b0b 0%, #030303 75%);
            border: 8px solid #e9af0b;
            border-radius: 26px;
        }

        .pattern {
            position: absolute;
            left: -3.55%;
            top: -3.45%;
            width: 107.1%;
            height: 106.9%;
            max-width: none;
            z-index: -1;
            object-fit: fill;
            object-position: center;
            pointer-events: none;
            opacity: .3
        }

        .top {
            position: absolute;
            top: 80px;
            left: 115px;
            right: 145px;
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
        }

        .brand {
            display: flex;
            gap: 35px;
            align-items: flex-start;
            color: var(--gold);
        }

        .brand-logo {
            width: 895px;
            height: 226px;
            object-fit: contain;
            display: block;
        }

        .motto {
            font-size: 40px;
            line-height: 1.45;
            letter-spacing: .16em;
            border-left: 8px solid var(--gold);
            padding-left: 70px;
            color: var(--gold);
            margin-top: 10px;
        }

        .main {
            position: absolute;
            top: 340px;
            left: 360px;
            right: 360px;
            text-align: center;
        }

        .heading {
            font-size: 150px;
            font-weight: 700;
            letter-spacing: .28em;
            color: #f2c659;
            margin: 0 0 5px .28em;
            line-height: 1.3;
        }

        .subhead {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 65px;
            letter-spacing: .5em;
            font-size: 53px;
            margin: 0 0 95px .5em;
        }

        .subhead:before,
        .subhead:after {
            content: "";
            display: block;
            width: 10%;
            height: 8px;
            background: var(--gold);
        }

        .certify {
            font-size: 37px;
            letter-spacing: .05em;
            margin-bottom: 10px;
        }

        .recipient {
            height: 120px;
            width: 45%;
            margin: 10px auto 45px;
            border-bottom: 8px solid var(--gold);
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 57px;
            font-weight: 600;
            color: var(--gold);
        }

        .college {
            font-size: 39px;
            letter-spacing: .03em;
            margin-bottom: 25px;
        }

        .gold {
            color: var(--gold);
            font-weight: 700;
        }

        .event {
            font-family: 'Cormorant Garamond', Georgia, serif;
            font-size: 79px;
            font-weight: 700;
            color: var(--gold);
            margin: 25px 0 0;
            line-height: 1;
        }

        .event-sub {
            font-size: 39px;
            margin: 10px 0 35px;
            letter-spacing: .03em;
        }

        .conducted {
            font-size: 37px;
            margin-bottom: 45px;
        }

        .description {
            font-size: 37px;
            line-height: 1.5;
            letter-spacing: .015em;
            margin: 30px auto;
            max-width: 82%;
        }

        .pillars {
            display: flex;
            justify-content: center;
            align-items: center;
            margin: 95px auto 0;
            width: 72%;
            gap: 70px;
        }

        .pillar {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 25px;
            flex: 1;
            text-align: left;
            font-size: 30px;
            line-height: 1.55;
        }

        .pillar img {
            width: 145px;
            height: 145px;
            object-fit: contain;
            flex-shrink: 0;
        }

        .pillar+.pillar {
            border-left: 4px solid var(--gold);
            padding-left: 70px;
        }

        .footer {
            position: absolute;
            bottom: 115px;
            left: 115px;
            right: 180px;
            display: flex;
            justify-content: space-between;
            align-items: flex-end;
            font-size: 35px;
            line-height: 1.5;
        }

        .date strong {
            display: block;
            color: var(--gold);
            font-size: 1.1em;
        }

        .signature {
            text-align: center;
            min-width: 20%;
        }

        .signature img {
            width: 228px;
            height: 180px;
            object-fit: contain;
            display: block;
            margin: 0 auto;
        }

        .sigline {
            height: 4px;
            background: var(--gold);
            margin: 0 auto 20px;
            width: 100%;
        }

        .signature .role {
            color: var(--gold);
        }

        .credential-id {
            position: absolute;
            bottom: 50px;
            right: 180px;
            font-size: 32px;
            color: var(--gold);
        }
    </style>
</head>
<body style="width: 3579px; height: 2551px; min-height: 2551px; margin: 0; padding: 0; overflow: visible;">
    <section class="background">
        <img class="pattern" src="{{base_url}}/assets/svg/certificate/educator/Rareminds_Transparent_Gold_Design.svg" alt="" aria-hidden="true">
        <header class="top">
            <div class="brand">
                <img class="brand-logo" src="{{base_url}}/assets/svg/certificate/educator/RM_Logo.svg" alt="Rareminds - Applied Learning. Transforming Work." width="895" height="226">
            </div>
            <div class="motto">LET'S BUILD<br>THE FUTURE.<br>TOGETHER.</div>
        </header>
        <main class="main">
            <h1 class="heading">CERTIFICATE</h1>
            <div class="subhead">{{certificate_type}}</div>
            <div class="certify">This is to certify that</div>
            <div class="recipient">{{learner_name_upper}}</div>
            <div class="college">of <span class="gold">{{college_name}}</span> {{achievement_text}}</div>
            <h2 class="event">"{{course_name}}"</h2>
            <div class="event-sub">A Future Educator Discovery Session</div>
            <div class="conducted">{{date_label}} <span class="gold">{{completion_date}}</span></div>
            <p class="description">Through guided reflection and a practical classroom experience, the session provided opportunities to explore personal educator tendencies, recognise different learner needs and discover how teaching approaches can be adapted to support understanding.</p>
            <p class="description" style="margin-top: 20px;">Participants were encouraged to identify a teaching strength and a capability to develop next, taking a meaningful step towards reflective, adaptable and future-ready teaching practice.</p>
            <div class="pillars">
                <div class="pillar">
                    <img src="{{base_url}}/assets/svg/certificate/educator/01_Discover_Your_Strengths.svg" alt="">
                    <span>Discover<br>Your Strengths</span>
                </div>
                <div class="pillar">
                    <img src="{{base_url}}/assets/svg/certificate/educator/02_Understand_Your_Learners.svg" alt="">
                    <span>Understand<br>Your Learners</span>
                </div>
                <div class="pillar">
                    <img src="{{base_url}}/assets/svg/certificate/educator/03_Build_Your_Next_Capability.svg" alt="">
                    <span>Build Your<br>Next Capability</span>
                </div>
            </div>
        </main>
        <footer class="footer">
            <div class="date">Date of Issue:<strong>{{issue_date}}</strong></div>
            <div class="signature">
                <img src="{{base_url}}/assets/svg/certificate/educator/sign.svg" alt="Subashini Ramaswamy signature" width="228" height="180">
                <div class="sigline"></div>
                <div>Subashini Ramaswamy</div>
                <div class="role">Founder | Rareminds</div>
            </div>
        </footer>
        <div class="credential-id">Credential ID: {{credential_id}}</div>
    </section>
</body>
</html>$tpl$)
ON CONFLICT (code, version) DO NOTHING;

INSERT INTO public.certificate_template_assignments (template_id, course_id, learner_group)
SELECT t.id, NULL, rule.learner_group
FROM (VALUES
  ('standard_blue', 'school_learner'),
  ('standard_blue', 'college_learner'),
  ('educator_gold', 'teacher')
) AS rule(code, learner_group)
JOIN public.certificate_templates t ON t.code = rule.code AND t.version = 1 AND t.status = 'published'
WHERE NOT EXISTS (SELECT 1 FROM public.certificate_template_assignments)
ON CONFLICT ON CONSTRAINT certificate_template_assignments_scope_key DO NOTHING;

COMMIT;
