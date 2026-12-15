-- Starting certificate designs and rules, the same as the designs that used to be in the app code:
--   teacher -> gold, school and college learners -> blue.
-- The purple 100k learner design has no rule here: an admin picks it for a course in sp-dash-2.
-- The dev and production files are identical. Safe to run again: existing rows are never changed.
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

INSERT INTO public.certificate_templates (code, version, name, status, width, height, labels, html_template)
VALUES ('learner_100k_purple', 1, '100k Learner (Purple)', 'published', 1055, 1491,
$labels${}$labels$::jsonb,
$tpl$<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My Learning Signature — Rareminds Certificate</title>
  <style>
/* My Learning Signature: 100K Future-Ready Learners. Portrait, 1055x1491. */
body{margin:0}
.background,.background *{box-sizing:border-box}
.background{position:relative;width:1055px;height:1491px;overflow:hidden;background:#fcf8f4;color:#231d26;font-family:Arial,Helvetica,sans-serif}
.artwork{position:absolute;left:0;top:0;width:1055px;height:1491px}
.content-layer{position:absolute;inset:0;z-index:1}
.brand-logo{position:absolute;left:55px;top:42px;width:317px;height:auto}
.slogan{position:absolute;left:807px;top:52px;border-left:4px solid #ffe250;padding-left:26px;min-height:73px;color:#ffe962;font-size:20px;font-weight:500;line-height:1.37;letter-spacing:1.1px}
.hero-heading-svg{position:absolute;left:198px;top:142px;width:660px;height:auto;display:block;overflow:visible}
.recognise{position:absolute;top:472px;left:230px;width:595px;display:flex;align-items:center;justify-content:center;gap:33px;color:#260c3d;font-size:25px;white-space:nowrap}
.recognise::before,.recognise::after{content:'';flex:1 1 auto;max-width:145px;height:2px;background:#d79b0b}
.learner-name{position:absolute;top:505px;left:92px;width:871px;height:114px;display:flex;align-items:center;justify-content:center;text-align:center;color:#4a0c57;font-weight:700;font-size:52px;line-height:1.08;letter-spacing:-1.5px;overflow-wrap:anywhere}
.ribbon-group{position:absolute;left:153px;top:619px;width:722px;height:56px;display:flex;align-items:center;justify-content:center;gap:10px}
.ribbon-line{height:2px;background:#d08c03;flex:1 1 auto;min-width:70px}
.ribbon{position:relative;width:498px;height:43px;flex:0 0 498px;display:grid;place-items:center;color:#27073d;font-size:26px;font-weight:800;letter-spacing:3px;white-space:nowrap;text-shadow:0 1px #ffffff80}
.profile-zone{position:absolute;top:696px;left:60px;width:935px;min-height:178px}
.profile-name{margin:1px auto 0;width:800px;text-align:center;font-size:27px;font-weight:800;line-height:1.36;letter-spacing:-.45px;color:#410c50;text-transform:uppercase}
.laurel{position:absolute;width:76px;height:144px;top:3px}.laurel.left{left:0}.laurel.right{right:0}
.profile-description{margin:12px auto 0;width:800px;text-align:center;font-size:23px;font-style:italic;line-height:1.35;color:#2a163b}
.gold-rule{position:absolute;top:893px;left:196px;width:633px;height:3px;background:#c68b08}
.initiative{position:absolute;left:100px;top:921px;width:855px;color:#2c113f;text-align:center;font-size:26px;line-height:1.35}
.initiative strong{color:#460a55;font-weight:700}
.value-strip{position:absolute;top:1026px;left:204px;width:647px;height:133px;display:flex;align-items:flex-start;justify-content:space-between}
.value-item{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;width:172px}
.value-item img{width:91px;height:87px}
.value-item .value-label{color:#3d0a4d;font-weight:800;font-size:25px;line-height:1;letter-spacing:3px;white-space:nowrap}
.value-divider{position:relative;width:2.5px;height:56px;background:#d7980b;margin-top:18px;flex:0 0 auto;align-self:flex-start}
.value-divider::after{content:'•';position:absolute;left:50%;top:72px;transform:translateX(-50%);display:block;color:#d99800;font-size:28px;font-weight:900;line-height:1}
.footer-info{position:absolute;left:110px;top:1198px;width:380px;color:#290c3a;font-size:19px;line-height:1.82}.footer-info .cert-id{font-size:15px;letter-spacing:-0.2px;word-break:break-all;display:inline-block;max-width:380px}
.footer-info strong{font-weight:700}
.footer-separator{position:absolute;left:510px;top:1158px;height:96px;width:3px;background:#d1970a}
.sign-block{position:absolute;top:1124px;left:560px;width:350px;text-align:center;color:#401052}
.hand-signature{display:block;margin:0 auto;width:150px;height:90px}
.sign-rule{width:100%;height:2px;background:#bd8000}
.sign-name{font-weight:800;font-size:21px;margin-top:7px;line-height:1.25}
.sign-subtitle{margin-top:4px;font-size:20px;line-height:1.2}
.sign-subtitle .gold-text{color:#d39808;font-weight:700}
.sign-subtitle .bar{color:#b98a08;margin:0 7px}
.disclaimer{position:absolute;top:1344px;left:120px;width:815px;color:#27173c;font-style:italic;text-align:center;font-size:18px;line-height:1.3}
</style>
</head>
<body>
<section class="background">
      <img class="artwork" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMDU1IiBoZWlnaHQ9IjE0OTEiIHZpZXdCb3g9IjAgMCAxMDU1IDE0OTEiPjxkZWZzPjxyYWRpYWxHcmFkaWVudCBpZD0icGFwZXJHbG93IiBjeD0iNTElIiBjeT0iNTUlIiByPSI4MSUiPjxzdG9wIG9mZnNldD0iMCIgc3RvcC1jb2xvcj0iI2ZmZmVmYiIvPjxzdG9wIG9mZnNldD0iLjU1IiBzdG9wLWNvbG9yPSIjZmNmOGY1Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjZWZlMGQ5Ii8+PC9yYWRpYWxHcmFkaWVudD48cmFkaWFsR3JhZGllbnQgaWQ9InJpZ2h0U2hlZW4iIGN4PSI3NSUiIGN5PSIxNSUiIHI9Ijg1JSI+PHN0b3Agc3RvcC1jb2xvcj0iI2ZmZmZmZiIgc3RvcC1vcGFjaXR5PSIuMjQiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNmZmZmZmYiIHN0b3Atb3BhY2l0eT0iMCIvPjwvcmFkaWFsR3JhZGllbnQ+PGZpbHRlciBpZD0ic29mdEdyYWluIiB4PSIwIiB5PSIwIiB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIj48ZmVUdXJidWxlbmNlIHR5cGU9ImZyYWN0YWxOb2lzZSIgYmFzZUZyZXF1ZW5jeT0iLjYiIG51bU9jdGF2ZXM9IjIiIHNlZWQ9IjE0IiBzdGl0Y2hUaWxlcz0ic3RpdGNoIiAvPjwvZmlsdGVyPjwvZGVmcz48cmVjdCB4PSIwIiB5PSIwIiB3aWR0aD0iMTA1NSIgaGVpZ2h0PSIxNDkxIiBmaWxsPSJ1cmwoI3BhcGVyR2xvdykiIC8+PHJlY3QgeD0iMCIgeT0iMCIgd2lkdGg9IjEwNTUiIGhlaWdodD0iMTQ5MSIgZmlsbD0iI2ZmZiIgZmlsdGVyPSJ1cmwoI3NvZnRHcmFpbikiIG9wYWNpdHk9Ii4wMzUiIC8+PHJlY3QgeD0iMCIgeT0iMCIgd2lkdGg9IjEwNTUiIGhlaWdodD0iMTQ5MSIgZmlsbD0idXJsKCNyaWdodFNoZWVuKSIgLz48ZyBzdHlsZT0ibWl4LWJsZW5kLW1vZGU6bXVsdGlwbHkiPjxnIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2JjYjFiNyIgc3Ryb2tlLXdpZHRoPSIxLjA1IiBvcGFjaXR5PSIuMTciPjxwYXRoIGQ9Ik0xMTAwIDQwNSBDOTM2IDQ0Myw4MTggNTI5LDgzNiA3OTUiIC8+PHBhdGggZD0iTTExMDkgNDEzIEM5NDQgNDU3LDgyOCA1NDIsODQyIDgwNyIgLz48cGF0aCBkPSJNMTExOCA0MjEgQzk1MiA0NzEsODM4IDU1NSw4NDggODE5IiAvPjxwYXRoIGQ9Ik0xMTI3IDQyOSBDOTYwIDQ4NSw4NDggNTY4LDg1NCA4MzEiIC8+PHBhdGggZD0iTTExMzYgNDM3IEM5NjggNDk5LDg1OCA1ODEsODYwIDg0MyIgLz48cGF0aCBkPSJNMTE0NSA0NDUgQzk3NiA1MTMsODY4IDU5NCw4NjYgODU1IiAvPjxwYXRoIGQ9Ik0xMTU0IDQ1MyBDOTg0IDUyNyw4NzggNjA3LDg3MiA4NjciIC8+PHBhdGggZD0iTTExNjMgNDYxIEM5OTIgNTQxLDg4OCA2MjAsODc4IDg3OSIgLz48cGF0aCBkPSJNMTE3MiA0NjkgQzEwMDAgNTU1LDg5OCA2MzMsODg0IDg5MSIgLz48cGF0aCBkPSJNMTE4MSA0NzcgQzEwMDggNTY5LDkwOCA2NDYsODkwIDkwMyIgLz48cGF0aCBkPSJNMTE5MCA0ODUgQzEwMTYgNTgzLDkxOCA2NTksODk2IDkxNSIgLz48cGF0aCBkPSJNMTE5OSA0OTMgQzEwMjQgNTk3LDkyOCA2NzIsOTAyIDkyNyIgLz48cGF0aCBkPSJNMTIwOCA1MDEgQzEwMzIgNjExLDkzOCA2ODUsOTA4IDkzOSIgLz48cGF0aCBkPSJNMTIxNyA1MDkgQzEwNDAgNjI1LDk0OCA2OTgsOTE0IDk1MSIgLz48cGF0aCBkPSJNMTIyNiA1MTcgQzEwNDggNjM5LDk1OCA3MTEsOTIwIDk2MyIgLz48cGF0aCBkPSJNMTIzNSA1MjUgQzEwNTYgNjUzLDk2OCA3MjQsOTI2IDk3NSIgLz48cGF0aCBkPSJNMTI0NCA1MzMgQzEwNjQgNjY3LDk3OCA3MzcsOTMyIDk4NyIgLz48cGF0aCBkPSJNMTI1MyA1NDEgQzEwNzIgNjgxLDk4OCA3NTAsOTM4IDk5OSIgLz48cGF0aCBkPSJNMTI2MiA1NDkgQzEwODAgNjk1LDk5OCA3NjMsOTQ0IDEwMTEiIC8+PHBhdGggZD0iTS0xOTAgNzA1IEM3OCA3NzUsMTkwIDg4MiwtOTAgMTAyNyIgLz48cGF0aCBkPSJNLTE4MiA3MTMgQzg3IDc4MywyMDEgODkwLC04MyAxMDM1IiAvPjxwYXRoIGQ9Ik0tMTc0IDcyMSBDOTYgNzkxLDIxMiA4OTgsLTc2IDEwNDMiIC8+PHBhdGggZD0iTS0xNjYgNzI5IEMxMDUgNzk5LDIyMyA5MDYsLTY5IDEwNTEiIC8+PHBhdGggZD0iTS0xNTggNzM3IEMxMTQgODA3LDIzNCA5MTQsLTYyIDEwNTkiIC8+PHBhdGggZD0iTS0xNTAgNzQ1IEMxMjMgODE1LDI0NSA5MjIsLTU1IDEwNjciIC8+PHBhdGggZD0iTS0xNDIgNzUzIEMxMzIgODIzLDI1NiA5MzAsLTQ4IDEwNzUiIC8+PHBhdGggZD0iTS0xMzQgNzYxIEMxNDEgODMxLDI2NyA5MzgsLTQxIDEwODMiIC8+PHBhdGggZD0iTS0xMjYgNzY5IEMxNTAgODM5LDI3OCA5NDYsLTM0IDEwOTEiIC8+PHBhdGggZD0iTS0xMTggNzc3IEMxNTkgODQ3LDI4OSA5NTQsLTI3IDEwOTkiIC8+PHBhdGggZD0iTS0xMTAgNzg1IEMxNjggODU1LDMwMCA5NjIsLTIwIDExMDciIC8+PHBhdGggZD0iTS0xMDIgNzkzIEMxNzcgODYzLDMxMSA5NzAsLTEzIDExMTUiIC8+PHBhdGggZD0iTS05NCA4MDEgQzE4NiA4NzEsMzIyIDk3OCwtNiAxMTIzIiAvPjxwYXRoIGQ9Ik0tODYgODA5IEMxOTUgODc5LDMzMyA5ODYsMSAxMTMxIiAvPjxwYXRoIGQ9Ik0tNzggODE3IEMyMDQgODg3LDM0NCA5OTQsOCAxMTM5IiAvPjxwYXRoIGQ9Ik0tNzAgODI1IEMyMTMgODk1LDM1NSAxMDAyLDE1IDExNDciIC8+PHBhdGggZD0iTS02MiA4MzMgQzIyMiA5MDMsMzY2IDEwMTAsMjIgMTE1NSIgLz48cGF0aCBkPSJNLTU0IDg0MSBDMjMxIDkxMSwzNzcgMTAxOCwyOSAxMTYzIiAvPjxwYXRoIGQ9Ik0tMTcwIDEyMjAgQzUgMTI4Myw3NSAxNDA5LDEyNSAxNTQwIiAvPjxwYXRoIGQ9Ik0tMTYxIDEyMjYgQzEyIDEyOTAsODcgMTQxNSwxMzQgMTU0MCIgLz48cGF0aCBkPSJNLTE1MiAxMjMyIEMxOSAxMjk3LDk5IDE0MjEsMTQzIDE1NDAiIC8+PHBhdGggZD0iTS0xNDMgMTIzOCBDMjYgMTMwNCwxMTEgMTQyNywxNTIgMTU0MCIgLz48cGF0aCBkPSJNLTEzNCAxMjQ0IEMzMyAxMzExLDEyMyAxNDMzLDE2MSAxNTQwIiAvPjxwYXRoIGQ9Ik0tMTI1IDEyNTAgQzQwIDEzMTgsMTM1IDE0MzksMTcwIDE1NDAiIC8+PHBhdGggZD0iTS0xMTYgMTI1NiBDNDcgMTMyNSwxNDcgMTQ0NSwxNzkgMTU0MCIgLz48cGF0aCBkPSJNLTEwNyAxMjYyIEM1NCAxMzMyLDE1OSAxNDUxLDE4OCAxNTQwIiAvPjxwYXRoIGQ9Ik0tOTggMTI2OCBDNjEgMTMzOSwxNzEgMTQ1NywxOTcgMTU0MCIgLz48cGF0aCBkPSJNLTg5IDEyNzQgQzY4IDEzNDYsMTgzIDE0NjMsMjA2IDE1NDAiIC8+PHBhdGggZD0iTS04MCAxMjgwIEM3NSAxMzUzLDE5NSAxNDY5LDIxNSAxNTQwIiAvPjxwYXRoIGQ9Ik0tNzEgMTI4NiBDODIgMTM2MCwyMDcgMTQ3NSwyMjQgMTU0MCIgLz48cGF0aCBkPSJNLTYyIDEyOTIgQzg5IDEzNjcsMjE5IDE0ODEsMjMzIDE1NDAiIC8+PHBhdGggZD0iTS01MyAxMjk4IEM5NiAxMzc0LDIzMSAxNDg3LDI0MiAxNTQwIiAvPjxwYXRoIGQ9Ik0tNDQgMTMwNCBDMTAzIDEzODEsMjQzIDE0OTMsMjUxIDE1NDAiIC8+PC9nPjwvZz48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9InB1cnBsZVRvcCIgeDE9IjAiIHkxPSIwIiB4Mj0iMSIgeTI9IjEiPjxzdG9wIHN0b3AtY29sb3I9IiMyMDAwMjYiLz48c3RvcCBvZmZzZXQ9Ii4yNSIgc3RvcC1jb2xvcj0iIzUwMDE1YiIvPjxzdG9wIG9mZnNldD0iLjYyIiBzdG9wLWNvbG9yPSIjM2MwMDRiIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjMjQwMDJlIi8+PC9saW5lYXJHcmFkaWVudD48cmFkaWFsR3JhZGllbnQgaWQ9InB1cnBsZUdsb3ciIGN4PSI2MiUiIGN5PSIyMSUiIHI9IjcwJSI+PHN0b3Agc3RvcC1jb2xvcj0iIzhhMjQ5NSIgc3RvcC1vcGFjaXR5PSIuNTUiLz48c3RvcCBvZmZzZXQ9Ii42NSIgc3RvcC1jb2xvcj0iIzUwMDA1YSIgc3RvcC1vcGFjaXR5PSIuMTIiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMwMDAiIHN0b3Atb3BhY2l0eT0iMCIvPjwvcmFkaWFsR3JhZGllbnQ+PGxpbmVhckdyYWRpZW50IGlkPSJtZXRhbGxpY0dvbGQiIHgxPSIuMDQiIHkxPSIuMSIgeDI9Ii43OCIgeTI9Ii45Ij48c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiM4ZjRmMDAiLz48c3RvcCBvZmZzZXQ9Ii4xMiIgc3RvcC1jb2xvcj0iI2VhYjMzNiIvPjxzdG9wIG9mZnNldD0iLjI1IiBzdG9wLWNvbG9yPSIjZmZmMGExIi8+PHN0b3Agb2Zmc2V0PSIuMzUiIHN0b3AtY29sb3I9IiNkMzhiMDAiLz48c3RvcCBvZmZzZXQ9Ii40OCIgc3RvcC1jb2xvcj0iI2ZmZjFhNCIvPjxzdG9wIG9mZnNldD0iLjYyIiBzdG9wLWNvbG9yPSIjZGI5YjEzIi8+PHN0b3Agb2Zmc2V0PSIuODIiIHN0b3AtY29sb3I9IiNmZmRjNmQiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNiOTc0MDAiLz48L2xpbmVhckdyYWRpZW50PjxjbGlwUGF0aCBpZD0iaGVhZGVyQ2xpcCI+PHBhdGggZD0iTTAgMEgxMDU1VjE5NCBDOTU1IDIzNiA4OTMgMzE5IDc5MCAzNjQgQzY1MiA0MjYgNTQzIDQyMyA0MDEgMzk3IEMyNDMgMzcxIDExMCA0MDAgMCA0NzFaIi8+PC9jbGlwUGF0aD48L2RlZnM+PHBhdGggZD0iTTAgMEgxMDU1VjE5NCBDOTU1IDIzNiA4OTMgMzE5IDc5MCAzNjQgQzY1MiA0MjYgNTQzIDQyMyA0MDEgMzk3IEMyNDMgMzcxIDExMCA0MDAgMCA0NzFaIiBmaWxsPSJ1cmwoI3B1cnBsZVRvcCkiIC8+PGcgY2xpcC1wYXRoPSJ1cmwoI2hlYWRlckNsaXApIj48cmVjdCB3aWR0aD0iMTA1NSIgaGVpZ2h0PSI1MTUiIGZpbGw9InVybCgjcHVycGxlR2xvdykiIC8+PGcgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjZDk4ZWJjIiBzdHJva2Utd2lkdGg9Ii43NSIgb3BhY2l0eT0iLjE4Ij48cGF0aCBkPSJNLTI1IDMyNCBDNDggMTg5LCAxMjkgMTQ0LCAyNzIgMTg1IiAvPjxwYXRoIGQ9Ik0tMjUgMzM2IEM0OCAyMDEsIDEyOSAxNTYsIDI3MiAxOTciIC8+PHBhdGggZD0iTS0yNSAzNDggQzQ4IDIxMywgMTI5IDE2OCwgMjcyIDIwOSIgLz48cGF0aCBkPSJNLTI1IDM2MCBDNDggMjI1LCAxMjkgMTgwLCAyNzIgMjIxIiAvPjxwYXRoIGQ9Ik0tMjUgMzcyIEM0OCAyMzcsIDEyOSAxOTIsIDI3MiAyMzMiIC8+PHBhdGggZD0iTS0yNSAzODQgQzQ4IDI0OSwgMTI5IDIwNCwgMjcyIDI0NSIgLz48cGF0aCBkPSJNLTI1IDM5NiBDNDggMjYxLCAxMjkgMjE2LCAyNzIgMjU3IiAvPjxwYXRoIGQ9Ik0tMjUgNDA4IEM0OCAyNzMsIDEyOSAyMjgsIDI3MiAyNjkiIC8+PHBhdGggZD0iTS0yNSA0MjAgQzQ4IDI4NSwgMTI5IDI0MCwgMjcyIDI4MSIgLz48cGF0aCBkPSJNLTI1IDQzMiBDNDggMjk3LCAxMjkgMjUyLCAyNzIgMjkzIiAvPjxwYXRoIGQ9Ik0tMjUgNDQ0IEM0OCAzMDksIDEyOSAyNjQsIDI3MiAzMDUiIC8+PHBhdGggZD0iTS0yNSA0NTYgQzQ4IDMyMSwgMTI5IDI3NiwgMjcyIDMxNyIgLz48cGF0aCBkPSJNLTI1IDQ2OCBDNDggMzMzLCAxMjkgMjg4LCAyNzIgMzI5IiAvPjxwYXRoIGQ9Ik0tMjUgNDgwIEM0OCAzNDUsIDEyOSAzMDAsIDI3MiAzNDEiIC8+PHBhdGggZD0iTSA2MjAgLTEwIEMgNjUwIDg1LCA2MTAgMTU1LCA1NDAgMjM1IiAvPjxwYXRoIGQ9Ik0gNjM0IC0xMCBDIDY2NSA4NSwgNjI2IDE1NSwgNTUzIDIzNSIgLz48cGF0aCBkPSJNIDY0OCAtMTAgQyA2ODAgODUsIDY0MiAxNTUsIDU2NiAyMzUiIC8+PHBhdGggZD0iTSA2NjIgLTEwIEMgNjk1IDg1LCA2NTggMTU1LCA1NzkgMjM1IiAvPjxwYXRoIGQ9Ik0gNjc2IC0xMCBDIDcxMCA4NSwgNjc0IDE1NSwgNTkyIDIzNSIgLz48cGF0aCBkPSJNIDY5MCAtMTAgQyA3MjUgODUsIDY5MCAxNTUsIDYwNSAyMzUiIC8+PHBhdGggZD0iTSA3MDQgLTEwIEMgNzQwIDg1LCA3MDYgMTU1LCA2MTggMjM1IiAvPjxwYXRoIGQ9Ik0gNzE4IC0xMCBDIDc1NSA4NSwgNzIyIDE1NSwgNjMxIDIzNSIgLz48cGF0aCBkPSJNIDczMiAtMTAgQyA3NzAgODUsIDczOCAxNTUsIDY0NCAyMzUiIC8+PHBhdGggZD0iTSA3NDYgLTEwIEMgNzg1IDg1LCA3NTQgMTU1LCA2NTcgMjM1IiAvPjwvZz48cGF0aCBkPSJNIDU4OCAtMjIgUSA1MTggOTkgNDAyIDEyOSBRIDUwOCAxNDIgNTkwIDE2IFEgNjI4IC0zMyA2OTYgLTUzIiBmaWxsPSIjYzA2MGI2IiBvcGFjaXR5PSIuMTIiIC8+PHBhdGggZD0iTTAgMzg1IEM2OCAyNDYgMTI3IDIwNiAyNTMgMjE4IiBzdHJva2U9IiNmODkzZDciIHN0cm9rZS13aWR0aD0iMSIgb3BhY2l0eT0iLjE2IiBmaWxsPSJub25lIiAvPjwvZz48cGF0aCBkPSJNMCA0NzEgQzExMCA0MDAgMjQzIDM3MSA0MDEgMzk3IEM1NDMgNDIzIDY1MiA0MjYgNzkwIDM2NCBDODkzIDMxOSA5NTUgMjM2IDEwNTUgMTk0IEwxMDU1IDIxNyBDOTU1IDI1OCA4OTQgMzM0IDgwMSAzODIgQzY1MiA0NDcgNTM3IDQ0MSAzOTggNDE1IEMyMzkgMzkxIDEyMyA0MzYgMCA1MTggWiIgZmlsbD0idXJsKCNtZXRhbGxpY0dvbGQpIiAvPjxwYXRoIGQ9Ik0wIDQ3MSBDMTEwIDQwMCAyNDMgMzcxIDQwMSAzOTcgQzU0MyA0MjMgNjUyIDQyNiA3OTAgMzY0IEM4OTMgMzE5IDk1NSAyMzYgMTA1NSAxOTQiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2ZmZjRhZSIgc3Ryb2tlLXdpZHRoPSIyLjYiIG9wYWNpdHk9Ii45NSIgLz48cGF0aCBkPSJNMCA1MTUgQzExOCA0MzIgMjM5IDM4OSA0MDAgNDEyIEM1NDUgNDQxIDY1MSA0NDYgODAyIDM3OCBDODk5IDMzMiA5NTUgMjYwIDEwNTUgMjE1IiBzdHJva2U9IiNhMTVhMDAiIGZpbGw9Im5vbmUiIHN0cm9rZS13aWR0aD0iMS40IiBvcGFjaXR5PSIuODgiIC8+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJmb290ZXJQdXJwbGUiIHgxPSIwIiB4Mj0iMSIgeTI9Ii40Ij48c3RvcCBzdG9wLWNvbG9yPSIjMzEwMDM5Ii8+PHN0b3Agb2Zmc2V0PSIuNTUiIHN0b3AtY29sb3I9IiM2ODAwNmUiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiMyODAwMmYiLz48L2xpbmVhckdyYWRpZW50PjxsaW5lYXJHcmFkaWVudCBpZD0iZm9vdGVyR29sZCIgeDE9IjAiIHgyPSIuNyIgeTI9IjEiPjxzdG9wIHN0b3AtY29sb3I9IiNhZDY5MDAiLz48c3RvcCBvZmZzZXQ9Ii4yNSIgc3RvcC1jb2xvcj0iI2ZmZTQ4NyIvPjxzdG9wIG9mZnNldD0iLjQ1IiBzdG9wLWNvbG9yPSIjZDU4ZTAyIi8+PHN0b3Agb2Zmc2V0PSIuNjciIHN0b3AtY29sb3I9IiNmZmYwYTQiLz48c3RvcCBvZmZzZXQ9IjEiIHN0b3AtY29sb3I9IiNhZDVkMDAiLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cGF0aCBkPSJNMCAxNDkxIEMxNjAgMTQ4NCAzMTAgMTQ2OCA0NTAgMTQ0NCBDNjE2IDE0MDYgNjkyIDE0NDYgNzcxIDE0NTQgQzg3NiAxNDY3IDk2MyAxMzg2IDEwNTUgMTM3MCBMMTA1NSAxNDkxWiIgZmlsbD0idXJsKCNmb290ZXJQdXJwbGUpIiAvPjxwYXRoIGQ9Ik0wIDE0OTEgQzE2MCAxNDg0IDMxMCAxNDY4IDQ1MCAxNDQ0IEM2MTYgMTQwNiA2OTIgMTQ0NiA3NzEgMTQ1NCBDODc2IDE0NjcgOTYzIDEzODYgMTA1NSAxMzcwIiBmaWxsPSJub25lIiBzdHJva2U9InVybCgjZm9vdGVyR29sZCkiIHN0cm9rZS13aWR0aD0iMTAiIC8+PHBhdGggZD0iTTAgMTQ5MSBDMTYwIDE0ODQgMzEwIDE0NjggNDUwIDE0NDQgQzYxNiAxNDA2IDY5MiAxNDQ2IDc3MSAxNDU0IEM4NzYgMTQ2NyA5NjMgMTM4NiAxMDU1IDEzNzAiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2ZmZjNhNyIgc3Ryb2tlLXdpZHRoPSIxLjYiIC8+PHBhdGggZD0iTTYyMCAxNDg4IEM4MDAgMTQ0NyA5MDcgMTQxOSAxMDU1IDE0MTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzkzMGM5MCIgb3BhY2l0eT0iLjI0IiBzdHJva2Utd2lkdGg9IjMiIC8+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJyaWJib25Hb2xkIiBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgeDE9IjI3Ni4zIiB5MT0iNTgzLjMiIHgyPSI3NTEuNyIgeTI9IjcxMC43Ij48c3RvcCBvZmZzZXQ9IjAiIHN0b3AtY29sb3I9IiNjMDdiMDAiLz48c3RvcCBvZmZzZXQ9IjAuMTEiIHN0b3AtY29sb3I9IiNmYmQwNjEiLz48c3RvcCBvZmZzZXQ9IjAuMjYiIHN0b3AtY29sb3I9IiNmZmYwYjQiLz48c3RvcCBvZmZzZXQ9IjAuNDMiIHN0b3AtY29sb3I9IiNmN2MwNDciLz48c3RvcCBvZmZzZXQ9IjAuNjIiIHN0b3AtY29sb3I9IiNmZmYwYWQiLz48c3RvcCBvZmZzZXQ9IjAuOSIgc3RvcC1jb2xvcj0iI2Q2OGUwNyIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2VmYjMyMiIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxwYXRoIGQ9Ik0yNzkuOSA2MjUuNUg3NDguMUw3NjMgNjQ3LjBMNzQ4LjEgNjY4LjVIMjc5LjlMMjY1IDY0Ny4wWiIgZmlsbD0idXJsKCNyaWJib25Hb2xkKSIvPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBpZD0iYm9yZGVyR29sZCIgeDE9IjAiIHkxPSIwIiB4Mj0iMSIgeTI9IjEiPjxzdG9wIHN0b3AtY29sb3I9IiNmZmYxNmUiLz48c3RvcCBvZmZzZXQ9Ii40NSIgc3RvcC1jb2xvcj0iI2VkYWMxMyIvPjxzdG9wIG9mZnNldD0iLjczIiBzdG9wLWNvbG9yPSIjZTlhMDE5Ii8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjZmZkYTY3Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHJlY3QgeD0iMTgiIHk9IjE4IiB3aWR0aD0iMTAxOCIgaGVpZ2h0PSIxNDU0IiByeD0iMjYiIGZpbGw9Im5vbmUiIHN0cm9rZT0idXJsKCNib3JkZXJHb2xkKSIgc3Ryb2tlLXdpZHRoPSIyLjUiLz48L3N2Zz4=" alt="" aria-hidden="true">
      <div class="content-layer">
        <img class="brand-logo" src="data:image/webp;base64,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" alt="RAREMINDS — Applied Learning, Transforming Work">
        <div class="slogan">LET’S BUILD<br>THE FUTURE.<br>TOGETHER.</div>
        <img class="hero-heading-svg" src="data:image/webp;base64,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" width="660" height="224" alt="My Learning Signature — Discover Your Strengths. Explore Your Potential.">
        <div class="recognise">This is to recognise</div>
        <div class="learner-name">{{learner_name_upper}}</div>
        <div class="ribbon-group"><span class="ribbon-line"></span><div class="ribbon">YOUR DISCOVERY PROFILE</div><span class="ribbon-line"></span></div>
        <div class="profile-zone">
          <img class="laurel left" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMTAiIGhlaWdodD0iMTgwIiB2aWV3Qm94PSIwIDAgMTEwIDE4MCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnb2xkIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMCI+PHN0b3Agc3RvcC1jb2xvcj0iI2I5NzkwOCIvPjxzdG9wIG9mZnNldD0iLjI1IiBzdG9wLWNvbG9yPSIjZmZlYjg1Ii8+PHN0b3Agb2Zmc2V0PSIuNTMiIHN0b3AtY29sb3I9IiNkZjljMDYiLz48c3RvcCBvZmZzZXQ9Ii43OCIgc3RvcC1jb2xvcj0iI2ZmZjViNCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2I1NzkwMCIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxnIGZpbGw9InVybCgjZ29sZCkiIHN0cm9rZT0iI2FjNzYwOCIgc3Ryb2tlLXdpZHRoPSIxIj48cGF0aCBkPSJNODAgMTcwUTIzIDExNSA3MyA4IiBmaWxsPSJub25lIiBzdHJva2U9IiNhYjc5MDQiIHN0cm9rZS13aWR0aD0iMyIvPjxwYXRoIGQ9Ik03NSAyOFEzOSAyNCA1OCA0UTcwIDkgNzUgMjhaIi8+PHBhdGggZD0iTTYzIDQ5UTIzIDQyIDQ0IDIwUTU3IDI4IDYzIDQ5WiIvPjxwYXRoIGQ9Ik01NiA3MFExNCA2MSAzMyA0MlE0OCA1MSA1NiA3MFoiLz48cGF0aCBkPSJNNTMgOTRRMTEgODQgMjUgNjVRNDIgNzUgNTMgOTRaIi8+PHBhdGggZD0iTTU3IDExNlExNiAxMDggMjQgOTBRNDUgOTcgNTcgMTE2WiIvPjxwYXRoIGQ9Ik02NCAxMzhRMjggMTMzIDMyIDExNFE1NCAxMTYgNjQgMTM4WiIvPjxwYXRoIGQ9Ik04MCAxNTlRNDQgMTU0IDQ1IDEzNlE3MCAxMzggODAgMTU5WiIvPjxwYXRoIGQ9Ik03NCAyOVE5MSAxMCA5MyAwUTc1IDUgNzQgMjlaIi8+PHBhdGggZD0iTTYyIDUzUTkyIDM2IDkxIDE5UTcwIDMwIDYyIDUzWiIvPjxwYXRoIGQ9Ik01NSA3OFE4NyA1OCA4NiA0NVE2NSA1NSA1NSA3OFoiLz48cGF0aCBkPSJNNTQgMTAzUTg0IDg2IDgzIDcwUTY0IDc5IDU0IDEwM1oiLz48cGF0aCBkPSJNNjAgMTI3UTg5IDEwOCA4NCA5NFE2OCAxMDMgNjAgMTI3WiIvPjwvZz48L3N2Zz4=" alt="" aria-hidden="true">
          <div class="profile-name">{{course_name}}</div>
          <img class="laurel right" src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMTAiIGhlaWdodD0iMTgwIiB2aWV3Qm94PSIwIDAgMTEwIDE4MCI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnb2xkIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMCI+PHN0b3Agc3RvcC1jb2xvcj0iI2I5NzkwOCIvPjxzdG9wIG9mZnNldD0iLjI1IiBzdG9wLWNvbG9yPSIjZmZlYjg1Ii8+PHN0b3Agb2Zmc2V0PSIuNTMiIHN0b3AtY29sb3I9IiNkZjljMDYiLz48c3RvcCBvZmZzZXQ9Ii43OCIgc3RvcC1jb2xvcj0iI2ZmZjViNCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2I1NzkwMCIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxnIHRyYW5zZm9ybT0idHJhbnNsYXRlKDExMCAwKSBzY2FsZSgtMSAxKSI+PGcgZmlsbD0idXJsKCNnb2xkKSIgc3Ryb2tlPSIjYWM3NjA4IiBzdHJva2Utd2lkdGg9IjEiPjxwYXRoIGQ9Ik04MCAxNzBRMjMgMTE1IDczIDgiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2FiNzkwNCIgc3Ryb2tlLXdpZHRoPSIzIi8+PHBhdGggZD0iTTc1IDI4UTM5IDI0IDU4IDRRNzAgOSA3NSAyOFoiLz48cGF0aCBkPSJNNjMgNDlRMjMgNDIgNDQgMjBRNTcgMjggNjMgNDlaIi8+PHBhdGggZD0iTTU2IDcwUTE0IDYxIDMzIDQyUTQ4IDUxIDU2IDcwWiIvPjxwYXRoIGQ9Ik01MyA5NFExMSA4NCAyNSA2NVE0MiA3NSA1MyA5NFoiLz48cGF0aCBkPSJNNTcgMTE2UTE2IDEwOCAyNCA5MFE0NSA5NyA1NyAxMTZaIi8+PHBhdGggZD0iTTY0IDEzOFEyOCAxMzMgMzIgMTE0UTU0IDExNiA2NCAxMzhaIi8+PHBhdGggZD0iTTgwIDE1OVE0NCAxNTQgNDUgMTM2UTcwIDEzOCA4MCAxNTlaIi8+PHBhdGggZD0iTTc0IDI5UTkxIDEwIDkzIDBRNzUgNSA3NCAyOVoiLz48cGF0aCBkPSJNNjIgNTNROTIgMzYgOTEgMTlRNzAgMzAgNjIgNTNaIi8+PHBhdGggZD0iTTU1IDc4UTg3IDU4IDg2IDQ1UTY1IDU1IDU1IDc4WiIvPjxwYXRoIGQ9Ik01NCAxMDNRODQgODYgODMgNzBRNjQgNzkgNTQgMTAzWiIvPjxwYXRoIGQ9Ik02MCAxMjdRODkgMTA4IDg0IDk0UTY4IDEwMyA2MCAxMjdaIi8+PC9nPjwvZz48L3N2Zz4=" alt="" aria-hidden="true">
          <div class="profile-description">Demonstrating adaptability, collaborative problem-solving, and a future-ready learning mindset.</div>
        </div>
        <div class="gold-rule" aria-hidden="true"></div>
        <div class="initiative">For beginning their journey of self-exploration through the<br>Rareminds <strong>100K Future-Ready Learners</strong> Initiative.</div>
        <div class="value-strip">
          <div class="value-item"><img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMzAiIGhlaWdodD0iMTI1IiB2aWV3Qm94PSIwIDAgMTMwIDEyNSI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnb2xkIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMCI+PHN0b3Agc3RvcC1jb2xvcj0iI2I5NzkwOCIvPjxzdG9wIG9mZnNldD0iLjI1IiBzdG9wLWNvbG9yPSIjZmZlYjg1Ii8+PHN0b3Agb2Zmc2V0PSIuNTMiIHN0b3AtY29sb3I9IiNkZjljMDYiLz48c3RvcCBvZmZzZXQ9Ii43OCIgc3RvcC1jb2xvcj0iI2ZmZjViNCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2I1NzkwMCIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxjaXJjbGUgY3g9IjY1IiBjeT0iNjIiIHI9IjQ3IiBmaWxsPSJub25lIiBzdHJva2U9IiM0YTBlNWIiIHN0cm9rZS13aWR0aD0iNSIvPjxjaXJjbGUgY3g9IjY1IiBjeT0iNjIiIHI9IjMiIGZpbGw9IiM0YTBlNWIiLz48cGF0aCBkPSJNNjUgMTh2MTJNNjUgOTR2MTJNMjEgNjJoMTJNOTcgNjJoMTIiIHN0cm9rZT0iIzRhMGU1YiIgc3Ryb2tlLXdpZHRoPSIzIi8+PHBhdGggZD0iTTQ4IDc5IDU5IDU2IDgzIDQyIDcyIDY5WiIgZmlsbD0iI2UwYTAwMCIvPjxwYXRoIGQ9Ik00OCA3OSA1OSA1NiA4MyA0MiA3MiA2OVoiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzliNjgwNCIgc3Ryb2tlLXdpZHRoPSIxIi8+PC9zdmc+" alt=""><span class="value-label">DISCOVER</span></div>
          <span class="value-divider" aria-hidden="true"></span>
          <div class="value-item"><img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMzAiIGhlaWdodD0iMTI1IiB2aWV3Qm94PSIwIDAgMTMwIDEyNSI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnb2xkIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMCI+PHN0b3Agc3RvcC1jb2xvcj0iI2I5NzkwOCIvPjxzdG9wIG9mZnNldD0iLjI1IiBzdG9wLWNvbG9yPSIjZmZlYjg1Ii8+PHN0b3Agb2Zmc2V0PSIuNTMiIHN0b3AtY29sb3I9IiNkZjljMDYiLz48c3RvcCBvZmZzZXQ9Ii43OCIgc3RvcC1jb2xvcj0iI2ZmZjViNCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2I1NzkwMCIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxnIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzQ1MGY1NSIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cGF0aCBkPSJNNjUgMTAzUTM5IDg1IDE0IDkxVjMwUTQwIDI0IDY1IDQyUTkwIDI0IDExNiAzMFY5MVE5MCA4NSA2NSAxMDNaIi8+PHBhdGggZD0iTTY1IDQyVjEwM00xNCAzNUg1VjEwNFEzOSA5OCA2NSAxMTRROTIgOTggMTI1IDEwNFYzNUgxMTYiLz48L2c+PHBhdGggZD0iTTY1IDlWMjdNNDIgMTZMNTEgMjlNODggMTZMNzggMjkiIHN0cm9rZT0iI2Q3OWEwMCIgc3Ryb2tlLXdpZHRoPSI1IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4=" alt=""><span class="value-label">LEARN</span></div>
          <span class="value-divider" aria-hidden="true"></span>
          <div class="value-item"><img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMzAiIGhlaWdodD0iMTI1IiB2aWV3Qm94PSIwIDAgMTMwIDEyNSI+PGRlZnM+PGxpbmVhckdyYWRpZW50IGlkPSJnb2xkIiB4MT0iMCIgeTE9IjAiIHgyPSIxIiB5Mj0iMCI+PHN0b3Agc3RvcC1jb2xvcj0iI2I5NzkwOCIvPjxzdG9wIG9mZnNldD0iLjI1IiBzdG9wLWNvbG9yPSIjZmZlYjg1Ii8+PHN0b3Agb2Zmc2V0PSIuNTMiIHN0b3AtY29sb3I9IiNkZjljMDYiLz48c3RvcCBvZmZzZXQ9Ii43OCIgc3RvcC1jb2xvcj0iI2ZmZjViNCIvPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iI2I1NzkwMCIvPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjxnIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzRhMTA1NCIgc3Ryb2tlLXdpZHRoPSI0IiBzdHJva2UtbGluZWpvaW49InJvdW5kIj48cGF0aCBkPSJNNjQgNyA4OCAxOSA4OCA0NyA2NCA2MCA0MCA0NyA0MCAxOVogTTQwIDE5IDY0IDMzIDg4IDE5IE02NCAzM1Y2MCIvPjxwYXRoIGQ9Ik00MCA2MyA2NCA3NiA2NCAxMDUgNDAgMTE4IDE2IDEwNSAxNiA3NlogTTE2IDc2IDQwIDkwIDY0IDc2IE00MCA5MFYxMTgiLz48cGF0aCBkPSJNODggNjMgMTEyIDc2IDExMiAxMDUgODggMTE4IDY0IDEwNSA2NCA3NlogTTY0IDc2IDg4IDkwIDExMiA3NiBNODggOTBWMTE4Ii8+PC9nPjxwYXRoIGQ9Ik04OCA5MCAxMTIgNzZWMTA1TDg4IDExOFoiIGZpbGw9Im5vbmUiIHN0cm9rZT0iI2Q5OWEwMCIgc3Ryb2tlLXdpZHRoPSIzIi8+PC9zdmc+" alt=""><span class="value-label">BUILD</span></div>
        </div>
        <div class="footer-info"><div><strong>Date of Issue:</strong> <span>{{issue_date}}</span></div><div><strong>Certificate ID:</strong> <span class="cert-id">{{credential_id}}</span></div></div>
        <div class="footer-separator" aria-hidden="true"></div>
        <div class="sign-block"><img class="hand-signature" src="data:image/webp;base64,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" alt="Handwritten signatory signature"><div class="sign-rule"></div><div class="sign-name">Subashini Ramaswamy</div><div class="sign-subtitle"><span>Founder</span><span class="bar">|</span><span class="gold-text">Rareminds</span></div></div>
        <div class="disclaimer">Discovery profiles reflect self-reported interests, not verified skill proficiency.</div>
      </div>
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
JOIN public.certificate_templates t ON t.code = rule.code AND t.version = 1
ON CONFLICT ON CONSTRAINT certificate_template_assignments_scope_key DO NOTHING;

COMMIT;
